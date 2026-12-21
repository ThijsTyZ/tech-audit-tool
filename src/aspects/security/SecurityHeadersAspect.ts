import ignore, { type Ignore } from 'ignore';
import path from 'node:path';

import {
  type ConfiguredHeader,
  type HeaderParseOptions,
  type HeaderSource,
  contentSecurityPolicy,
  headerSourceKindOfPath,
  mentionsHeaderConfiguration,
  parseHeaderSource,
  referrerPolicy,
  strictTransportSecurity,
  xFrameOptions,
} from './securityHeaderSources';
import {
  type AspectCacheInput,
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { toRelativePosixPath } from '../../utils/fileFilters';
import { globToRegExp, matchesAnyGlob } from '../../utils/glob';
import { readPackageJson } from '../../utils/packageDependencies';
import { defaultProjectIgnorePatterns } from '../../utils/projectFileScope';
import { parseDiffHeaderPath } from '../../utils/typeSafetyCounts';
import { extractAddedLines } from '../../utils/unifiedDiff';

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

/** The header names a removed diff line can mention; removing helmet removes all four. */
const removableHeaderNames: ReadonlyArray<string> = [
  contentSecurityPolicy,
  strictTransportSecurity,
  xFrameOptions,
  referrerPolicy,
];

interface PolicyFinding {
  /** The CSP directive the weakness is in, used to report it on that directive's line. */
  readonly directive?: string;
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

/**
 * A source that lets any origin (or inline data) serve scripts: `*`, a bare scheme such as
 * `https:`, `data:` or `blob:`, or a wildcard host such as `https://*` or `https://*:443/path`
 * (but not `https://*.example.com`).
 */
function isWildcardSource(source: string): boolean {
  const lowerCaseSource = source.toLowerCase();
  if (lowerCaseSource === '*' || /^[a-z][a-z\d+.-]*:$/u.test(lowerCaseSource)) return true;
  const host = lowerCaseSource.replace(/^[a-z][a-z\d+.-]*:\/\//u, '').split('/', 1)[0] ?? '';
  return host.split(':', 1)[0] === '*';
}

interface ScriptSourceWeaknesses {
  readonly isInlineAllowed: boolean;
  readonly isEvalAllowed: boolean;
  readonly wildcards: ReadonlyArray<string>;
}

/**
 * The weaknesses of a directive's sources. `hasComputedSource` marks a source computed as a
 * whole (such as a nonce callback), which may be a nonce or hash: it can neutralize
 * 'unsafe-inline', and host wildcards only together with 'strict-dynamic'.
 */
function analyzeScriptSources(
  sources: ReadonlyArray<string>,
  hasComputedSource: boolean,
): ScriptSourceWeaknesses {
  const lowerCaseSources = new Set(sources.map((source) => source.toLowerCase()));
  // With a nonce or hash, CSP2+ browsers ignore 'unsafe-inline'; it is only a CSP1 fallback.
  const hasNonceOrHash = hasComputedSource || sources.some((source) => isNonceOrHash(source));
  // With 'strict-dynamic' next to a nonce or hash, CSP3 browsers ignore host and scheme sources.
  const ignoresHostSources = hasNonceOrHash && lowerCaseSources.has("'strict-dynamic'");
  return {
    isInlineAllowed: lowerCaseSources.has("'unsafe-inline'") && !hasNonceOrHash,
    isEvalAllowed: lowerCaseSources.has("'unsafe-eval'"),
    wildcards: ignoresHostSources ? [] : sources.filter((source) => isWildcardSource(source)),
  };
}

/** The directive that governs a script context: the first of `names` the policy has. */
function governingDirective(
  directives: ReadonlyMap<string, ReadonlyArray<string>>,
  names: ReadonlyArray<string>,
): string | undefined {
  return names.find((name) => directives.has(name));
}

/**
 * Weaknesses of a Content-Security-Policy value: inline scripts or `eval` allowed, scripts
 * from any origin, or a script context without restriction. Script elements are governed by
 * `script-src-elem` and event-handler attributes by `script-src-attr`, both falling back to
 * `script-src` and then `default-src`; `eval` is governed by `script-src` / `default-src`
 * alone, and only elements can load external scripts.
 */
export function analyzeContentSecurityPolicy(
  policy: string,
  unknownDirectives: ReadonlySet<string> = new Set(),
): ReadonlyArray<PolicyFinding> {
  const directives = parseDirectives(policy);
  const scriptDirective = governingDirective(directives, ['script-src', 'default-src']);
  const elementDirective = governingDirective(directives, [
    'script-src-elem',
    'script-src',
    'default-src',
  ]);
  const attributeDirective = governingDirective(directives, [
    'script-src-attr',
    'script-src',
    'default-src',
  ]);
  const findings: Array<PolicyFinding> = [];
  // Without script-src / default-src, eval() is unrestricted even when script-src-elem and
  // script-src-attr cover every script element and attribute.
  if (scriptDirective === undefined) {
    findings.push({
      severity: 'medium',
      message:
        'Content-Security-Policy has no `script-src` or `default-src`, so scripts are not fully restricted',
      recommendation:
        "Add `default-src 'self'` (and a `script-src` for the origins you load scripts from).",
    });
  }
  const sourcesOf = (directive: string | undefined): ScriptSourceWeaknesses | undefined =>
    directive === undefined
      ? undefined
      : analyzeScriptSources(directives.get(directive) ?? [], unknownDirectives.has(directive));
  const element = sourcesOf(elementDirective);
  const attribute = sourcesOf(attributeDirective);
  let inlineDirective: string | undefined;
  if (element?.isInlineAllowed === true) {
    inlineDirective = elementDirective;
  } else if (attribute?.isInlineAllowed === true) {
    inlineDirective = attributeDirective;
  }
  if (inlineDirective !== undefined) {
    findings.push({
      directive: inlineDirective,
      severity: 'high',
      message: "Content-Security-Policy allows inline scripts ('unsafe-inline')",
      recommendation:
        "Remove 'unsafe-inline' from script-src; allow the inline scripts you need with a nonce or hash.",
    });
  }
  if (scriptDirective !== undefined && sourcesOf(scriptDirective)?.isEvalAllowed === true) {
    findings.push({
      directive: scriptDirective,
      severity: 'medium',
      message: "Content-Security-Policy allows eval() ('unsafe-eval')",
      recommendation:
        "Remove 'unsafe-eval' and replace eval/new Function in the code that needs it.",
    });
  }
  if (elementDirective !== undefined && element !== undefined && element.wildcards.length > 0) {
    findings.push({
      directive: elementDirective,
      severity: 'medium',
      message: `Content-Security-Policy allows scripts from any origin (${element.wildcards.join(', ')})`,
      recommendation:
        'List the specific origins scripts are loaded from instead of a wildcard or bare scheme.',
    });
  }
  return findings;
}

/** A finding for an HSTS value whose max-age is missing or shorter than 180 days. */
export function analyzeStrictTransportSecurity(value: string): PolicyFinding | undefined {
  // Only a whole `max-age=<digits>` directive (optionally quoted) counts, and browsers
  // ignore a header that repeats a directive.
  const directives = value
    .split(';')
    .map((directive) => directive.trim())
    .filter((directive) => directive !== '');
  const names = directives.map((directive) => directive.split('=', 1)[0]?.trim().toLowerCase());
  const isMalformed = new Set(names).size !== names.length;
  const maxAge = isMalformed
    ? undefined
    : directives
        .map((directive) =>
          /^max-age\s*=\s*(?<quote>"?)(?<seconds>\d+)\k<quote>$/iu.exec(directive),
        )
        .find((match) => match !== null)?.groups?.['seconds'];
  if (maxAge !== undefined && Number(maxAge) >= minimumHstsMaxAgeSeconds) return undefined;
  let message = 'Strict-Transport-Security has no max-age';
  if (isMalformed) message = 'Strict-Transport-Security repeats a directive, so browsers ignore it';
  else if (maxAge !== undefined) {
    message = `Strict-Transport-Security max-age is short (${maxAge} seconds)`;
  }
  return {
    severity: 'low',
    message,
    recommendation:
      'Use `max-age=31536000; includeSubDomains` (one year) once HTTPS works everywhere.',
  };
}

/** Lines a PR added, by project-relative POSIX path. */
type AddedLines = ReadonlyMap<string, ReadonlySet<number>>;

/**
 * An issue for a weak header value, on the line of its directive or value. When the PR added
 * a line the value depends on elsewhere (such as where a variable holding it is applied), the
 * issue is marked as introduced by the change, since diff-aware mode only sees its own line.
 */
function issueAt(
  header: ConfiguredHeader,
  finding: PolicyFinding,
  addedLines: ReadonlySet<number> | undefined,
): AuditIssue {
  const directiveLine =
    finding.directive === undefined ? undefined : header.directiveLines?.get(finding.directive);
  const line = directiveLine ?? header.line;
  const isIntroducedByChange = (header.relatedLines ?? []).some(
    (relatedLine) => addedLines?.has(relatedLine) === true,
  );
  return {
    severity: finding.severity,
    message: finding.message,
    filePath: header.filePath,
    ...(line === undefined ? {} : { line }),
    ...(isIntroducedByChange ? { isIntroducedByChange } : {}),
    recommendation: finding.recommendation,
  };
}

function analyzeHeaderValues(
  context: AuditContext,
  headers: ReadonlyArray<ConfiguredHeader>,
  addedLines: AddedLines,
): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];
  for (const header of headers) {
    if (header.value === undefined) continue;
    const added = addedLines.get(toRelativePosixPath(header.filePath, context.projectRoot));
    if (header.name === contentSecurityPolicy) {
      issues.push(
        ...analyzeContentSecurityPolicy(header.value, header.unknownDirectives).map((finding) =>
          issueAt(header, finding, added),
        ),
      );
    } else if (header.name === strictTransportSecurity) {
      const finding = analyzeStrictTransportSecurity(header.value);
      if (finding !== undefined) issues.push(issueAt(header, finding, added));
    }
  }
  return issues;
}

/**
 * Whether every CSP the project sends has a `frame-ancestors` that actually restricts framing
 * (no wildcard or bare scheme). Which of several policies a response ends up with (a later
 * `setHeader` replaces helmet's) is not traced, so one without it withholds the credit.
 */
function hasRestrictiveFrameAncestors(headers: ReadonlyArray<ConfiguredHeader>): boolean {
  const policies = headers.filter((header) => header.name === contentSecurityPolicy);
  return (
    policies.length > 0 &&
    policies.every((header) => {
      if (header.value === undefined) return false;
      const ancestors = parseDirectives(header.value).get('frame-ancestors');
      // A known wildcard allows framing whatever a computed source adds.
      if (ancestors?.some((source) => isWildcardSource(source)) === true) return false;
      // A computed frame-ancestors is given the benefit of the doubt, like any computed header.
      if (header.unknownDirectives?.has('frame-ancestors') === true) return true;
      // An empty source list matches no ancestor, so it blocks framing like 'none'.
      return ancestors !== undefined;
    })
  );
}

const referrerPolicyTokens: ReadonlySet<string> = new Set([
  'no-referrer',
  'no-referrer-when-downgrade',
  'origin',
  'origin-when-cross-origin',
  'same-origin',
  'strict-origin',
  'strict-origin-when-cross-origin',
  'unsafe-url',
]);

/**
 * Whether a header with a known literal value is one browsers ignore: an X-Frame-Options
 * other than DENY / SAMEORIGIN (ALLOW-FROM included, which current browsers drop), or a
 * Referrer-Policy without a single valid token. Unknown values are not judged.
 */
function isIgnoredByBrowsers(header: ConfiguredHeader): boolean {
  if (header.value === undefined) return false;
  const value = header.value.trim().toLowerCase();
  if (header.name === xFrameOptions) return value !== 'deny' && value !== 'sameorigin';
  if (header.name === referrerPolicy) {
    return !value.split(',').some((token) => referrerPolicyTokens.has(token.trim()));
  }
  return false;
}

/** Which of the four security headers the project's sources together send. */
function findSentHeaders(sources: ReadonlyArray<HeaderSource>): ReadonlySet<string> {
  const headers = sources.flatMap((source) => source.headers);
  const sent = new Set(
    headers.filter((header) => !isIgnoredByBrowsers(header)).map((header) => header.name),
  );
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
  removedHeaders: ReadonlySet<string>,
): ReadonlyArray<AuditIssue> {
  return sources.flatMap((source) =>
    source.disabledHeaders
      // A header the PR removed elsewhere is reported once, as removed by the PR.
      .filter((disabled) => !sentHeaders.has(disabled.name) && !removedHeaders.has(disabled.name))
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

/** The header configuration files a PR changes, and whether the PR adds the whole project. */
interface HeaderChanges {
  readonly paths: ReadonlyArray<ChangedHeaderPath>;
  /** The PR adds the project's `package.json`: every gap it has is new. */
  readonly isNewProject: boolean;
}

/** A header configuration file a PR changes, with the headers its diff removed. */
interface ChangedHeaderPath {
  /** Project-relative POSIX path. */
  readonly path: string;
  readonly removedHeaders: ReadonlySet<string>;
  /** Post-image line numbers the diff adds to the file. */
  readonly addedLines: ReadonlySet<number>;
}

/** Every header some changed file used to send and no longer does. */
function removedHeaderNames(changedPaths: ReadonlyArray<ChangedHeaderPath>): ReadonlySet<string> {
  return new Set(changedPaths.flatMap((changed) => [...changed.removedHeaders]));
}

/**
 * Issues for the security headers no source sends. A header a PR removed is reported against
 * the file it was removed from and marked as introduced by the change (a deletion has no added
 * line for diff-aware mode to match), even when a helmet option also switches it off; any
 * other against `filePath`, marked as introduced when `isNewProject`. A header a helmet option
 * switches off is otherwise left to its disabled-option finding.
 */
function findMissingHeaders(
  sources: ReadonlyArray<HeaderSource>,
  sentHeaders: ReadonlySet<string>,
  filePath: string | undefined,
  changes: HeaderChanges,
): ReadonlyArray<AuditIssue> {
  const disabled = new Set(
    sources.flatMap((source) => source.disabledHeaders).map((header) => header.name),
  );
  const removed = removedHeaderNames(changes.paths);
  return requiredHeaders
    .filter(({ name }) => !sentHeaders.has(name) && (!disabled.has(name) || removed.has(name)))
    .map(({ name, severity, why }) => {
      const removedFrom = changes.paths.find((changed) => changed.removedHeaders.has(name))?.path;
      const reportedPath = removedFrom ?? filePath;
      const isIntroduced = removedFrom !== undefined || changes.isNewProject;
      return {
        severity,
        message: `Missing security header: ${headerLabels[name] ?? name}`,
        ...(reportedPath === undefined ? {} : { filePath: reportedPath }),
        ...(isIntroduced ? { isIntroducedByChange: true } : {}),
        recommendation: `Send ${headerLabels[name] ?? name}: ${why}.`,
      };
    });
}

/**
 * How to parse the project's header sources: the major version of its helmet dependency,
 * whose defaults differ per version. An unknown version (no dependency, a tag) is current.
 */
async function readParseOptions(context: AuditContext): Promise<HeaderParseOptions> {
  const packageJson = await readPackageJson(context);
  const range =
    packageJson?.dependencies?.['helmet'] ?? packageJson?.devDependencies?.['helmet'] ?? '';
  const major = /\d+/u.exec(range)?.[0];
  return major === undefined ? {} : { helmetMajor: Number(major) };
}

async function collectSources(context: AuditContext): Promise<ReadonlyArray<HeaderSource>> {
  const parseOptions = await readParseOptions(context);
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
    const source = parseHeaderSource(filePath, content, parseOptions);
    if (source !== undefined) sources.push(source);
  }
  return sources;
}

/** The removed lines inside a file's diff hunks (`---count;` is content there, not a header). */
function findRemovedLines(diffSection: string): ReadonlyArray<string> {
  const removed: Array<string> = [];
  let isInsideHunk = false;
  for (const line of diffSection.split('\n')) {
    if (line.startsWith('@@')) isInsideHunk = true;
    else if (line.startsWith('diff ')) isInsideHunk = false;
    else if (isInsideHunk && line.startsWith('-')) removed.push(line.slice(1));
  }
  return removed;
}

/**
 * A removed line that applied helmet: a call such as `helmet(...)` or `fastifyHelmet(...)`, or
 * a `register(...)` of it. Removing an import or a type reference applies nothing.
 */
function removesHelmetMiddleware(line: string): boolean {
  if (/^\s*import\b/u.test(line)) return false;
  return /helmet\s*\(/u.test(line) || /\bregister\([^)]*helmet/u.test(line);
}

const commentLinePattern = /^\s*(?:\/\/|\/\*|\*|#)/u;

/**
 * The security headers the removed lines of a file's diff mention, by complete header name
 * and outside comments. Only a fallback for when the pre-change file cannot be read.
 */
function findRemovedHeadersInDiff(diffSection: string): ReadonlySet<string> {
  const removedLines = findRemovedLines(diffSection)
    .filter((line) => !commentLinePattern.test(line))
    .map((line) => line.toLowerCase());
  if (removedLines.some((line) => removesHelmetMiddleware(line))) {
    return new Set(removableHeaderNames);
  }
  return new Set(
    removableHeaderNames.filter((name) => {
      const pattern = new RegExp(String.raw`(?<![\w-])${name}(?![\w-])`, 'u');
      return removedLines.some((line) => pattern.test(line));
    }),
  );
}

/**
 * The security headers one source sends on its own, by exact header name. HSTS a hosting
 * platform adds by itself is not the file's: deleting the file does not remove it.
 */
function sentHeaderNames(source: HeaderSource | undefined): ReadonlySet<string> {
  if (source === undefined) return new Set();
  const sent = new Set(findSentHeaders([source]));
  if (!source.headers.some((header) => header.name === strictTransportSecurity)) {
    sent.delete(strictTransportSecurity);
  }
  return sent;
}

/**
 * The header configuration a file had at `commit` (read at `basePath`, its pre-image path),
 * or undefined when it had none.
 */
async function readBaseSource(
  context: AuditContext,
  commit: string,
  basePath: string,
): Promise<HeaderSource | undefined> {
  const content = await context.execCommandWithArgs('git', ['show', `${commit}:./${basePath}`]);
  if (content === '') return undefined;
  // Parsed by its pre-image name, so a renamed-away config keeps its kind.
  return parseHeaderSource(basePath, content, await readParseOptions(context));
}

/** The per-file sections of a unified diff, keyed by absolute post-image path. */
function splitDiffByFile(diffText: string, gitRoot: string): ReadonlyMap<string, string> {
  const sections = new Map<string, string>();
  for (const section of diffText.split(/^(?=diff --git )/mu)) {
    const header = section.split('\n', 1)[0] ?? '';
    const filePath = parseDiffHeaderPath(header);
    if (filePath !== undefined) sections.set(path.resolve(gitRoot, filePath), section);
  }
  return sections;
}

/** The project-relative path a renamed file had before the PR, from its diff section. */
function renamedFrom(
  diffSection: string,
  gitRoot: string,
  projectRoot: string,
): string | undefined {
  const previousPath = /^rename from (?<path>[^"\n].*)$/mu.exec(diffSection)?.groups?.['path'];
  return previousPath === undefined
    ? undefined
    : toRelativePosixPath(path.resolve(gitRoot, previousPath), projectRoot);
}

/** Whether a file's diff section creates or deletes it. */
function hasFileMode(diffSection: string, mode: 'new' | 'deleted'): boolean {
  return new RegExp(`^${mode} file mode`, 'mu').test(diffSection);
}

/**
 * Whether a changed code or nginx file can have sent or removed headers: it sends some now, or
 * its current text or diff mentions header configuration (an aliased helmet's import stays in
 * the file, or its removal shows in the diff). Other files are not read from git.
 */
async function canAffectHeaders(
  context: AuditContext,
  relativePath: string,
  diffSection: string,
): Promise<boolean> {
  if (mentionsHeaderConfiguration(diffSection)) return true;
  try {
    return mentionsHeaderConfiguration(await context.readFile(relativePath));
  } catch {
    return false;
  }
}

/** The removed headers of one changed file, by comparing it with its pre-image when known. */
async function findRemovedHeaders(
  context: AuditContext,
  file: { readonly relativePath: string; readonly diffSection: string; readonly basePath: string },
  currentSource: HeaderSource | undefined,
  baseCommit: string | undefined,
): Promise<{ readonly removedHeaders: ReadonlySet<string>; readonly hasBaseSource: boolean }> {
  if (baseCommit === undefined) {
    return { removedHeaders: findRemovedHeadersInDiff(file.diffSection), hasBaseSource: false };
  }
  // Compare what the file sent before and after, parsed the same way.
  const baseSource = await readBaseSource(context, baseCommit, file.basePath);
  const currentNames = sentHeaderNames(currentSource);
  return {
    removedHeaders: new Set(
      [...sentHeaderNames(baseSource)].filter(
        (name) => removableHeaderNames.includes(name) && !currentNames.has(name),
      ),
    ),
    hasBaseSource: baseSource !== undefined,
  };
}

/** The project's `.gitignore` rules, or undefined when it has none. */
async function readGitignore(context: AuditContext): Promise<Ignore | undefined> {
  try {
    return ignore().add(await context.readFile('.gitignore'));
  } catch {
    return undefined;
  }
}

/**
 * Whether a changed file (project-relative POSIX path) is one the audit covers: an existing
 * file must be one of `context.files`; a deleted one, which that list no longer holds, is
 * judged by the same rules the file collector applies: no build output or tooling directories,
 * sub-projects, configured `ignore` globs or `.gitignore`d paths. Unlike source-code filters,
 * `public/`, `docker/` and `config/` directories count: header configs live there.
 */
async function createHeaderScopeFilter(
  context: AuditContext,
): Promise<(relativePath: string, isDeleted: boolean) => boolean> {
  const auditedFiles = new Set(
    context.files.map((file) => toRelativePosixPath(file, context.projectRoot)),
  );
  const workspacePrefixes = (context.workspacePaths ?? []).map(
    (workspacePath) => `${toRelativePosixPath(workspacePath, context.projectRoot)}/`,
  );
  const ignoreGlobs = [...defaultProjectIgnorePatterns, ...(context.config.ignore ?? [])].map(
    (pattern) => globToRegExp(pattern),
  );
  const gitignore = await readGitignore(context);
  return (relativePath, isDeleted) => {
    if (relativePath === '' || relativePath.startsWith('../')) return false;
    if (!isDeleted) return auditedFiles.has(relativePath);
    return (
      !workspacePrefixes.some((prefix) => relativePath.startsWith(prefix)) &&
      !matchesAnyGlob(relativePath, ignoreGlobs) &&
      gitignore?.ignores(relativePath) !== true
    );
  };
}

/**
 * The header configuration files a PR changes: every changed Next.js, Vercel, Netlify or
 * `_headers` config, and nginx or code files that still set headers or whose diff removes
 * header configuration. Only files the audit covers count (the same ignore and sub-project
 * rules as `context.files`, deleted files included); a renamed file is compared with its
 * pre-image path. One whole-PR diff is read, only when such a file needs it.
 */
async function findChangedHeaderPaths(
  context: AuditContext,
  sources: ReadonlyArray<HeaderSource>,
): Promise<HeaderChanges> {
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const changedFiles = await context.getChangedFiles();
  if (changedFiles.length === 0) return { paths: [], isNewProject: false };
  const diffSections = splitDiffByFile(await context.getDiff(), gitRoot);
  // A file renamed away from a header config name (`next.config.mjs` → `.disabled`) counts too.
  const candidates = changedFiles
    .map((changedPath) => {
      const absolutePath = path.resolve(context.projectRoot, changedPath);
      const diffSection = diffSections.get(absolutePath) ?? '';
      const relativePath = toRelativePosixPath(changedPath, context.projectRoot);
      const basePath = renamedFrom(diffSection, gitRoot, context.projectRoot) ?? relativePath;
      return { relativePath, basePath, diffSection };
    })
    .filter(
      ({ relativePath, basePath }) =>
        headerSourceKindOfPath(relativePath) !== undefined ||
        headerSourceKindOfPath(basePath) !== undefined,
    );
  if (candidates.length === 0) return { paths: [], isNewProject: false };
  const isInScope = await createHeaderScopeFilter(context);
  const diffBase = await context.getPullRequestDiffBase?.();
  const baseCommit = diffBase?.commit;
  const changed: Array<ChangedHeaderPath> = [];
  for (const { relativePath, basePath, diffSection } of candidates) {
    const kind = headerSourceKindOfPath(relativePath) ?? headerSourceKindOfPath(basePath);
    if (!isInScope(relativePath, hasFileMode(diffSection, 'deleted'))) continue;
    const currentSource = sources.find(
      (source) => toRelativePosixPath(source.filePath, context.projectRoot) === relativePath,
    );
    const isAlwaysRelevant = kind !== 'code' && kind !== 'nginx';
    if (
      !isAlwaysRelevant &&
      currentSource === undefined &&
      !(await canAffectHeaders(context, relativePath, diffSection))
    ) {
      continue;
    }
    const { removedHeaders, hasBaseSource } = await findRemovedHeaders(
      context,
      { relativePath, diffSection, basePath },
      currentSource,
      baseCommit,
    );
    if (
      isAlwaysRelevant ||
      currentSource !== undefined ||
      hasBaseSource ||
      removedHeaders.size > 0
    ) {
      const addedLines = new Set(extractAddedLines(diffSection).map((line) => line.lineNumber));
      changed.push({ path: relativePath, removedHeaders, addedLines });
    }
  }
  const packageJsonSection = diffSections.get(path.resolve(context.projectRoot, 'package.json'));
  return {
    paths: changed,
    isNewProject: packageJsonSection !== undefined && hasFileMode(packageJsonSection, 'new'),
  };
}

/**
 * A Next.js, Express or Fastify project that sets no security headers anywhere. Express
 * without helmet is already reported by `auth-security`; Express with helmet installed but
 * never applied is reported here. An installed `@fastify/helmet` that is
 * never registered sends nothing, so the dependency alone does not count. Only runtime
 * `dependencies` count: a plugin or library with `next` as a peer or dev dependency is not a
 * deployed app. `isNewProject` is set in PR mode: a project the PR adds gets a finding marked
 * as introduced; for any other the finding is detached from its file, so an unrelated edit to
 * that file does not make it look new.
 */
async function findUnconfiguredFramework(
  context: AuditContext,
  isNewProject: boolean | undefined,
): Promise<AuditIssue | undefined> {
  const packageJson = await readPackageJson(context);
  if (packageJson === undefined) return undefined;
  const dependencies = new Set(Object.keys(packageJson.dependencies ?? {}));
  const locate = (
    filePath: string | undefined,
  ): Pick<AuditIssue, 'filePath' | 'isIntroducedByChange'> => {
    if (isNewProject === false || filePath === undefined) return {};
    return { filePath, ...(isNewProject === true ? { isIntroducedByChange: true } : {}) };
  };
  if (dependencies.has('next')) {
    const nextConfig = context.files.find(
      (filePath) => headerSourceKindOfPath(filePath) === 'next-config',
    );
    return {
      severity: 'medium',
      message: 'Next.js project sends no security headers',
      ...locate(nextConfig),
      recommendation:
        'Return Content-Security-Policy, Strict-Transport-Security, X-Frame-Options and Referrer-Policy from `headers()` in next.config (or set them in middleware or at the host).',
    };
  }
  if (dependencies.has('express') && dependencies.has('helmet')) {
    return {
      severity: 'medium',
      message: 'Express app has helmet installed but never applies it',
      ...locate('package.json'),
      recommendation: 'Apply it with `app.use(helmet())` before your routes.',
    };
  }
  if (dependencies.has('fastify')) {
    return {
      severity: 'medium',
      message: 'Fastify server sends no security headers',
      ...locate('package.json'),
      recommendation:
        'Register @fastify/helmet to send CSP, HSTS, X-Frame-Options and Referrer-Policy.',
    };
  }
  return undefined;
}

export class SecurityHeadersAspect implements AuditAspect {
  public readonly id = 'security-headers' as AspectId;
  public readonly name = 'Security Headers & CSP';
  /** PR mode reads the pre-change header files from git. */
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['git-head'];

  public async run(context: AuditContext): Promise<AspectResult> {
    const sources = await collectSources(context);
    const changes: HeaderChanges = context.isPullRequestMode
      ? await findChangedHeaderPaths(context, sources)
      : { paths: [], isNewProject: false };
    const changedPaths = changes.paths;

    if (context.isPullRequestMode && changedPaths.length === 0) {
      return this.result(100, 'No security header configuration changes in this PR.', '', []);
    }

    if (sources.length === 0 && changedPaths.some((changed) => changed.removedHeaders.size > 0)) {
      // The PR removed the last header source: every header it configured is now missing.
      const issues = findMissingHeaders(sources, new Set(), undefined, changes);
      const penalty = issues.reduce((total, issue) => total + severityPenalty[issue.severity], 0);
      return this.result(
        Math.max(0, 100 - penalty),
        `Found ${issues.length.toString()} security header issue(s).`,
        'This PR removes the last security header configuration.',
        issues,
      );
    }

    if (sources.length === 0) {
      // In a PR that removed nothing, the project sent no headers before either: the finding
      // is new only when the PR adds the project.
      const issue = await findUnconfiguredFramework(
        context,
        context.isPullRequestMode ? changes.isNewProject : undefined,
      );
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
      ...findDisabledHelmetHeaders(sources, sentHeaders, removedHeaderNames(changedPaths)),
      ...analyzeHeaderValues(
        context,
        sources.flatMap((source) => source.headers),
        new Map(changedPaths.map((changed) => [changed.path, changed.addedLines])),
      ),
      ...findMissingHeaders(
        sources,
        sentHeaders,
        // In a PR, only a header the PR removed (or every gap of a project the PR adds) is
        // attributed to it; other gaps pre-exist.
        context.isPullRequestMode && !changes.isNewProject ? undefined : sources[0]?.filePath,
        changes,
      ),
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
