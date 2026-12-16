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

/**
 * Platforms that send HSTS for every HTTPS deployment themselves. A bare `_headers` file is
 * not one: Cloudflare Pages reads it too, and does not add HSTS on its own.
 */
const hstsProvidingKinds: ReadonlySet<string> = new Set(['vercel', 'netlify']);

const headerLabels: Readonly<Record<string, string>> = {
  [contentSecurityPolicy]: 'Content-Security-Policy',
  [strictTransportSecurity]: 'Strict-Transport-Security',
  [xFrameOptions]: 'X-Frame-Options',
  [referrerPolicy]: 'Referrer-Policy',
};

/** Removed diff lines that mention a security header or helmet. */
const removedHeaderCodePattern =
  /^-.*(?:helmet|content-security-policy|strict-transport-security|x-frame-options|referrer-policy)/imu;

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

/** A well-formed `'nonce-…'` or `'sha256-…'` source; browsers ignore malformed ones. */
function isNonceOrHash(source: string): boolean {
  return /^'(?:nonce|sha256|sha384|sha512)-[\w+/-]+={0,2}'$/iu.test(source);
}

/** A source that lets any origin (or inline data) serve scripts. */
function isWildcardSource(source: string): boolean {
  return ['*', 'http:', 'https:', 'data:'].includes(source.toLowerCase());
}

interface ScriptSourceWeaknesses {
  readonly isInlineAllowed: boolean;
  readonly isEvalAllowed: boolean;
  readonly wildcards: ReadonlyArray<string>;
}

function analyzeScriptSources(sources: ReadonlyArray<string>): ScriptSourceWeaknesses {
  const lowerCaseSources = new Set(sources.map((source) => source.toLowerCase()));
  // With a nonce or hash, CSP2+ browsers ignore 'unsafe-inline'; it is only a CSP1 fallback.
  const hasNonceOrHash = sources.some((source) => isNonceOrHash(source));
  // With 'strict-dynamic' next to a nonce or hash, CSP3 browsers ignore host and scheme sources.
  const ignoresHostSources = hasNonceOrHash && lowerCaseSources.has("'strict-dynamic'");
  return {
    isInlineAllowed: lowerCaseSources.has("'unsafe-inline'") && !hasNonceOrHash,
    isEvalAllowed: lowerCaseSources.has("'unsafe-eval'"),
    wildcards: ignoresHostSources ? [] : sources.filter((source) => isWildcardSource(source)),
  };
}

/**
 * Weaknesses of a Content-Security-Policy value: inline scripts or `eval` allowed, scripts
 * from any origin, or no script restriction at all. Script elements are governed by
 * `script-src-elem` and event-handler attributes by `script-src-attr`, both falling back to
 * `script-src` and then `default-src`.
 */
export function analyzeContentSecurityPolicy(policy: string): ReadonlyArray<PolicyFinding> {
  const directives = parseDirectives(policy);
  const scriptSources = directives.get('script-src') ?? directives.get('default-src');
  const governingLists = [
    directives.get('script-src-elem') ?? scriptSources,
    directives.get('script-src-attr') ?? scriptSources,
  ].filter((sources) => sources !== undefined);
  if (governingLists.length === 0) {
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
  const weaknesses = governingLists.map((sources) => analyzeScriptSources(sources));
  const findings: Array<PolicyFinding> = [];
  if (weaknesses.some((weakness) => weakness.isInlineAllowed)) {
    findings.push({
      severity: 'high',
      message: "Content-Security-Policy allows inline scripts ('unsafe-inline')",
      recommendation:
        "Remove 'unsafe-inline' from script-src; allow the inline scripts you need with a nonce or hash.",
    });
  }
  if (weaknesses.some((weakness) => weakness.isEvalAllowed)) {
    findings.push({
      severity: 'medium',
      message: "Content-Security-Policy allows eval() ('unsafe-eval')",
      recommendation:
        "Remove 'unsafe-eval' and replace eval/new Function in the code that needs it.",
    });
  }
  const wildcards = [...new Set(weaknesses.flatMap((weakness) => weakness.wildcards))];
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

/** A CSP `frame-ancestors` that actually restricts framing (no wildcard or bare scheme). */
function hasRestrictiveFrameAncestors(headers: ReadonlyArray<ConfiguredHeader>): boolean {
  return headers.some((header) => {
    if (header.name !== contentSecurityPolicy || header.value === undefined) return false;
    const ancestors = parseDirectives(header.value).get('frame-ancestors');
    return (
      ancestors !== undefined &&
      ancestors.length > 0 &&
      !ancestors.some((source) => isWildcardSource(source))
    );
  });
}

/** Which of the four security headers the project's sources together send. */
function findSentHeaders(sources: ReadonlyArray<HeaderSource>): ReadonlySet<string> {
  const headers = sources.flatMap((source) => source.headers);
  const sent = new Set(headers.map((header) => header.name));
  if (hasRestrictiveFrameAncestors(headers)) sent.add(xFrameOptions);
  if (sources.some((source) => hstsProvidingKinds.has(source.kind))) {
    sent.add(strictTransportSecurity);
  }
  return sent;
}

/** helmet options that switch a header off while no other source sends it. */
function findDisabledHelmetHeaders(
  sources: ReadonlyArray<HeaderSource>,
  sentHeaders: ReadonlySet<string>,
): ReadonlyArray<AuditIssue> {
  return sources.flatMap((source) =>
    source.disabledHeaders
      .filter((disabled) => !sentHeaders.has(disabled.name))
      .map((disabled) => ({
        severity: 'medium' as const,
        message: `helmet is configured with \`${disabled.option}: false\`, so ${headerLabels[disabled.name] ?? disabled.name} is not sent`,
        filePath: disabled.filePath,
        line: disabled.line,
        recommendation: `Keep helmet's ${headerLabels[disabled.name] ?? disabled.name} and configure it instead of switching it off.`,
      })),
  );
}

const requiredHeaders: ReadonlyArray<{
  readonly name: string;
  readonly severity: Severity;
  readonly why: string;
}> = [
  {
    name: contentSecurityPolicy,
    severity: 'medium',
    why: 'it limits what an XSS can load and run',
  },
  { name: strictTransportSecurity, severity: 'medium', why: 'it keeps browsers on HTTPS' },
  { name: xFrameOptions, severity: 'low', why: 'it prevents clickjacking through framing' },
  {
    name: referrerPolicy,
    severity: 'low',
    why: 'it keeps URLs out of third-party Referer headers',
  },
];

/**
 * Issues for the security headers no source sends, reported against `filePath`. A header a
 * helmet option switches off is left to its disabled-option finding.
 */
function findMissingHeaders(
  sources: ReadonlyArray<HeaderSource>,
  sentHeaders: ReadonlySet<string>,
  filePath: string | undefined,
): ReadonlyArray<AuditIssue> {
  const disabled = new Set(
    sources.flatMap((source) => source.disabledHeaders).map((header) => header.name),
  );
  return requiredHeaders
    .filter(({ name }) => !sentHeaders.has(name) && !disabled.has(name))
    .map(({ name, severity, why }) => ({
      severity,
      message: `Missing security header: ${headerLabels[name] ?? name}`,
      ...(filePath === undefined ? {} : { filePath }),
      recommendation: `Send ${headerLabels[name] ?? name}: ${why}.`,
    }));
}

async function collectSources(context: AuditContext): Promise<ReadonlyArray<HeaderSource>> {
  const sources: Array<HeaderSource> = [];
  const filePaths = context.files
    .filter((filePath) => headerSourceKindOfPath(filePath) !== undefined)
    .toSorted((left, right) => left.localeCompare(right));
  for (const filePath of filePaths) {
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

/**
 * The header configuration files a PR changes (project-relative): every changed hosting,
 * Next.js or nginx config, and code files that still set headers or had header code removed.
 */
async function findChangedHeaderPaths(
  context: AuditContext,
  sources: ReadonlyArray<HeaderSource>,
): Promise<ReadonlyArray<string>> {
  const sourcePaths = new Set(
    sources.map((source) => toRelativePosixPath(source.filePath, context.projectRoot)),
  );
  const changed: Array<string> = [];
  for (const changedPath of await context.getChangedFiles()) {
    const relativePath = toRelativePosixPath(changedPath, context.projectRoot);
    const kind = headerSourceKindOfPath(relativePath);
    if (kind === undefined) continue;
    if (kind !== 'code' || sourcePaths.has(relativePath)) {
      changed.push(relativePath);
      continue;
    }
    const diff = await context.getDiff(changedPath);
    if (removedHeaderCodePattern.test(diff)) changed.push(relativePath);
  }
  return changed;
}

/**
 * The file a missing-header finding is reported against: in a PR the changed source (or a
 * changed config that no longer sets headers), otherwise the first source by path.
 */
function attributionPath(
  context: AuditContext,
  sources: ReadonlyArray<HeaderSource>,
  changedPaths: ReadonlyArray<string>,
): string | undefined {
  const changed = new Set(changedPaths);
  const changedSource = sources.find((source) =>
    changed.has(toRelativePosixPath(source.filePath, context.projectRoot)),
  );
  return changedSource?.filePath ?? changedPaths[0] ?? sources[0]?.filePath;
}

/**
 * A Next.js or Fastify project that sets no security headers anywhere. Express without
 * helmet is already reported by `auth-security`. An installed `@fastify/helmet` that is
 * never registered sends nothing, so the dependency alone does not count.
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
  if (dependencies.has('fastify')) {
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
    const changedPaths = context.isPullRequestMode
      ? await findChangedHeaderPaths(context, sources)
      : [];

    if (context.isPullRequestMode && changedPaths.length === 0) {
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

    const sentHeaders = findSentHeaders(sources);
    const issues = [
      ...findDisabledHelmetHeaders(sources, sentHeaders),
      ...analyzeHeaderValues(sources.flatMap((source) => source.headers)),
      ...findMissingHeaders(sources, sentHeaders, attributionPath(context, sources, changedPaths)),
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
