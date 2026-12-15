import {
  type ConfiguredHeader,
  type HeaderSource,
  contentSecurityPolicy,
  headerSourceKindOfPath,
  parseHeaderSource,
  referrerPolicy,
  strictTransportSecurity,
  xFrameOptions,
} from './securityHeaderSources';
import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { toRelativePosixPath } from '../../utils/fileFilters';
import { getAllDependencyNames, readPackageJson } from '../../utils/packageDependencies';

const severityPenalty: Readonly<Record<Severity, number>> = {
  critical: 25,
  high: 15,
  medium: 8,
  low: 3,
  info: 0,
};

/** HSTS shorter than 180 days protects too few return visits (and fails preload lists). */
const minimumHstsMaxAgeSeconds = 15_552_000;

/** Platforms that send HSTS for every HTTPS deployment themselves. */
const hstsProvidingKinds: ReadonlySet<string> = new Set(['vercel', 'netlify', 'headers-file']);

const headerLabels: Readonly<Record<string, string>> = {
  [contentSecurityPolicy]: 'Content-Security-Policy',
  [strictTransportSecurity]: 'Strict-Transport-Security',
  [xFrameOptions]: 'X-Frame-Options',
  [referrerPolicy]: 'Referrer-Policy',
};

interface PolicyFinding {
  readonly severity: Severity;
  readonly message: string;
  readonly recommendation: string;
}

/** CSP directives by lower-case name, each with its source list. */
function parseDirectives(policy: string): ReadonlyMap<string, ReadonlyArray<string>> {
  const directives = new Map<string, ReadonlyArray<string>>();
  for (const part of policy.split(';')) {
    const [name, ...sources] = part.trim().split(/\s+/u);
    if (name === undefined || name === '') continue;
    const key = name.toLowerCase();
    // The first occurrence of a directive wins; browsers ignore repeats.
    if (!directives.has(key)) directives.set(key, sources);
  }
  return directives;
}

function isNonceOrHash(source: string): boolean {
  return /^'(?:nonce-|sha256-|sha384-|sha512-)/iu.test(source);
}

/** A source that lets any origin (or inline data) serve scripts. */
function isWildcardSource(source: string): boolean {
  return ['*', 'http:', 'https:', 'data:'].includes(source.toLowerCase());
}

/**
 * Weaknesses of a Content-Security-Policy value: inline scripts or `eval` allowed, scripts
 * from any origin, or no script restriction at all. Scripts are governed by `script-src`,
 * falling back to `default-src`.
 */
export function analyzeContentSecurityPolicy(policy: string): ReadonlyArray<PolicyFinding> {
  const directives = parseDirectives(policy);
  const scriptSources = directives.get('script-src') ?? directives.get('default-src');
  if (scriptSources === undefined) {
    return [
      {
        severity: 'medium',
        message:
          'Content-Security-Policy has no `script-src` or `default-src`, so scripts are not restricted',
        recommendation:
          "Add `default-src 'self'` (and a `script-src` for the origins you load scripts from).",
      },
    ];
  }
  const findings: Array<PolicyFinding> = [];
  const lowerCaseSources = new Set(scriptSources.map((source) => source.toLowerCase()));
  // With a nonce or hash, CSP2+ browsers ignore 'unsafe-inline'; it is only a CSP1 fallback.
  const hasNonceOrHash = scriptSources.some((source) => isNonceOrHash(source));
  if (lowerCaseSources.has("'unsafe-inline'") && !hasNonceOrHash) {
    findings.push({
      severity: 'high',
      message: "Content-Security-Policy allows inline scripts ('unsafe-inline')",
      recommendation:
        "Remove 'unsafe-inline' from script-src; allow the inline scripts you need with a nonce or hash.",
    });
  }
  if (lowerCaseSources.has("'unsafe-eval'")) {
    findings.push({
      severity: 'medium',
      message: "Content-Security-Policy allows eval() ('unsafe-eval')",
      recommendation:
        "Remove 'unsafe-eval' and replace eval/new Function in the code that needs it.",
    });
  }
  const wildcards = scriptSources.filter((source) => isWildcardSource(source));
  if (wildcards.length > 0) {
    findings.push({
      severity: 'medium',
      message: `Content-Security-Policy allows scripts from any origin (${wildcards.join(', ')})`,
      recommendation:
        'List the specific origins scripts are loaded from instead of a wildcard or bare scheme.',
    });
  }
  return findings;
}

/** A finding for an HSTS value whose max-age is missing or shorter than 180 days. */
export function analyzeStrictTransportSecurity(value: string): PolicyFinding | undefined {
  const maxAge = /max-age\s*=\s*"?(?<seconds>\d+)/iu.exec(value)?.groups?.['seconds'];
  if (maxAge !== undefined && Number(maxAge) >= minimumHstsMaxAgeSeconds) return undefined;
  return {
    severity: 'low',
    message:
      maxAge === undefined
        ? 'Strict-Transport-Security has no max-age'
        : `Strict-Transport-Security max-age is short (${maxAge} seconds)`,
    recommendation:
      'Use `max-age=31536000; includeSubDomains` (one year) once HTTPS works everywhere.',
  };
}

function issueAt(header: ConfiguredHeader, finding: PolicyFinding): AuditIssue {
  return {
    severity: finding.severity,
    message: finding.message,
    filePath: header.filePath,
    ...(header.line === undefined ? {} : { line: header.line }),
    recommendation: finding.recommendation,
  };
}

function analyzeHeaderValues(headers: ReadonlyArray<ConfiguredHeader>): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  for (const header of headers) {
    if (header.value === undefined) continue;
    if (header.name === contentSecurityPolicy) {
      issues.push(
        ...analyzeContentSecurityPolicy(header.value).map((finding) => issueAt(header, finding)),
      );
    } else if (header.name === strictTransportSecurity) {
      const finding = analyzeStrictTransportSecurity(header.value);
      if (finding !== undefined) issues.push(issueAt(header, finding));
    }
  }
  return issues;
}

function hasFrameAncestors(headers: ReadonlyArray<ConfiguredHeader>): boolean {
  return headers.some(
    (header) =>
      header.name === contentSecurityPolicy &&
      header.value !== undefined &&
      parseDirectives(header.value).has('frame-ancestors'),
  );
}

/** Issues for the security headers no source sets, reported against the first source. */
function findMissingHeaders(sources: ReadonlyArray<HeaderSource>): ReadonlyArray<AuditIssue> {
  const headers = sources.flatMap((source) => source.headers);
  const configured = new Set(headers.map((header) => header.name));
  const filePath = sources[0]?.filePath;
  const missing: Array<{
    readonly name: string;
    readonly severity: Severity;
    readonly why: string;
  }> = [];
  if (!configured.has(contentSecurityPolicy)) {
    missing.push({
      name: contentSecurityPolicy,
      severity: 'medium',
      why: 'it limits what an XSS can load and run',
    });
  }
  const isHstsProvided = sources.some((source) => hstsProvidingKinds.has(source.kind));
  if (!configured.has(strictTransportSecurity) && !isHstsProvided) {
    missing.push({
      name: strictTransportSecurity,
      severity: 'medium',
      why: 'it keeps browsers on HTTPS',
    });
  }
  if (!configured.has(xFrameOptions) && !hasFrameAncestors(headers)) {
    missing.push({
      name: xFrameOptions,
      severity: 'low',
      why: 'it prevents clickjacking through framing',
    });
  }
  if (!configured.has(referrerPolicy)) {
    missing.push({
      name: referrerPolicy,
      severity: 'low',
      why: 'it keeps URLs out of third-party Referer headers',
    });
  }
  return missing.map(({ name, severity, why }) => ({
    severity,
    message: `Missing security header: ${headerLabels[name] ?? name}`,
    ...(filePath === undefined ? {} : { filePath }),
    recommendation: `Send ${headerLabels[name] ?? name}: ${why}.`,
  }));
}

function findDisabledHelmetHeaders(
  sources: ReadonlyArray<HeaderSource>,
): ReadonlyArray<AuditIssue> {
  return sources.flatMap((source) =>
    source.disabledHeaders.map((disabled) => ({
      severity: 'medium' as const,
      message: `helmet is configured with \`${disabled.option}: false\`, so ${headerLabels[disabled.name] ?? disabled.name} is not sent`,
      filePath: disabled.filePath,
      line: disabled.line,
      recommendation: `Keep helmet's ${headerLabels[disabled.name] ?? disabled.name} and configure it instead of switching it off.`,
    })),
  );
}

async function collectSources(context: AuditContext): Promise<ReadonlyArray<HeaderSource>> {
  const sources: Array<HeaderSource> = [];
  for (const filePath of context.files) {
    if (headerSourceKindOfPath(filePath) === undefined) continue;
    let content: string;
    try {
      content = await context.readFile(filePath);
    } catch {
      continue;
    }
    const source = parseHeaderSource(filePath, content);
    if (source !== undefined) sources.push(source);
  }
  return sources;
}

async function touchesHeaderSources(
  context: AuditContext,
  sources: ReadonlyArray<HeaderSource>,
): Promise<boolean> {
  const changedPaths = await context.getChangedFiles();
  const changedFiles = new Set(
    changedPaths.map((filePath) => toRelativePosixPath(filePath, context.projectRoot)),
  );
  return sources.some((source) =>
    changedFiles.has(toRelativePosixPath(source.filePath, context.projectRoot)),
  );
}

/**
 * A Next.js or Fastify project that sets no security headers anywhere. Express without
 * helmet is already reported by `auth-security`.
 */
async function findUnconfiguredFramework(context: AuditContext): Promise<AuditIssue | undefined> {
  const packageJson = await readPackageJson(context);
  if (packageJson === undefined) return undefined;
  const dependencies = new Set(getAllDependencyNames(packageJson));
  if (dependencies.has('next')) {
    const nextConfig = context.files.find(
      (filePath) => headerSourceKindOfPath(filePath) === 'next-config',
    );
    return {
      severity: 'medium',
      message: 'Next.js project sends no security headers',
      ...(nextConfig === undefined ? {} : { filePath: nextConfig }),
      recommendation:
        'Return Content-Security-Policy, Strict-Transport-Security, X-Frame-Options and Referrer-Policy from `headers()` in next.config (or set them in middleware or at the host).',
    };
  }
  if (dependencies.has('fastify') && !dependencies.has('@fastify/helmet')) {
    return {
      severity: 'medium',
      message: 'Fastify server sends no security headers',
      filePath: 'package.json',
      recommendation:
        'Register @fastify/helmet to send CSP, HSTS, X-Frame-Options and Referrer-Policy.',
    };
  }
  return undefined;
}

export class SecurityHeadersAspect implements AuditAspect {
  public readonly id = 'security-headers' as AspectId;
  public readonly name = 'Security Headers & CSP';

  public async run(context: AuditContext): Promise<AspectResult> {
    const sources = await collectSources(context);

    if (context.isPullRequestMode && !(await touchesHeaderSources(context, sources))) {
      return this.result(100, 'No security header configuration changes in this PR.', '', []);
    }

    if (sources.length === 0) {
      const issue = await findUnconfiguredFramework(context);
      return this.result(
        issue === undefined ? 100 : 100 - severityPenalty[issue.severity],
        issue === undefined
          ? 'No security header configuration found.'
          : 'No security headers are configured for this web project.',
        'Looked for headers in `next.config.*`, `vercel.json`, `netlify.toml`, `_headers`, nginx `*.conf`, helmet and `setHeader`-style calls.',
        issue === undefined ? [] : [issue],
      );
    }

    const issues = [
      ...findDisabledHelmetHeaders(sources),
      ...analyzeHeaderValues(sources.flatMap((source) => source.headers)),
      ...findMissingHeaders(sources),
    ];
    const penalty = issues.reduce((total, issue) => total + severityPenalty[issue.severity], 0);
    const details = sources
      .map((source) => {
        const names = [
          ...new Set(source.headers.map((header) => headerLabels[header.name] ?? header.name)),
        ];
        return `- \`${source.filePath}\` (${source.kind}): ${names.length === 0 ? 'no headers' : names.join(', ')}`;
      })
      .join('\n');
    const summary =
      issues.length === 0
        ? `Security headers configured in ${sources.length.toString()} place(s); no issues found.`
        : `Found ${issues.length.toString()} security header issue(s).`;
    return this.result(Math.max(0, 100 - penalty), summary, details, issues);
  }

  private result(
    score: number,
    summary: string,
    details: string,
    issues: ReadonlyArray<AuditIssue>,
  ): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues: [...issues],
    };
  }
}
