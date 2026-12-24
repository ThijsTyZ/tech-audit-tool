import fastGlob from 'fast-glob';
import fs from 'node:fs/promises';
import path from 'node:path';

import {
  type AspectCacheInput,
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type CustomRule,
  type CustomRuleFileScope,
  type ForbiddenImportRule,
  type ForbiddenPatternRule,
  type MaxFileLinesRule,
  type ProjectGraph,
  type ProjectGraphModule,
  type RequiredFileRule,
  type Severity,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
  type GitignoreFilter,
} from '../../utils/fileFilters';
import { globToRegExp, hasGlobSyntax, matchesAnyGlob } from '../../utils/glob';
import { buildProjectGraph, graphExtensions } from '../../utils/projectGraph';
import {
  extractChangedLineRangesByFile,
  parseDiffFileChanges,
  type LineRange,
} from '../../utils/unifiedDiff';

/** Extensions scanned by `forbiddenPattern` / `maxFileLines` when a rule sets no `files`. */
const defaultSourceExtensions: ReadonlyArray<string> = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
  '.css',
  '.scss',
];

const defaultSeverity: Severity = 'medium';

/** Score deducted per violation, by severity. */
const severityPenalties: Readonly<Record<Severity, number>> = {
  critical: 20,
  high: 10,
  medium: 5,
  low: 2,
  info: 0,
};

/** Violations reported per rule; the rest are summarised in one extra issue. */
const maxIssuesPerRule = 50;
const maxSnippetLength = 200;

/** Directories never searched when listing files on disk. */
const inventoryIgnorePatterns: ReadonlyArray<string> = ['**/node_modules/**', '**/.git/**'];

/** A file in scope, with the path to read it by and its project-relative POSIX path. */
interface ScopedFile {
  readonly readPath: string;
  readonly relativePath: string;
}

interface CompiledScope {
  readonly files: ReadonlyArray<RegExp> | undefined;
  readonly exclude: ReadonlyArray<RegExp>;
}

function compileScope(scope: CustomRuleFileScope): CompiledScope {
  return {
    files: scope.files?.map((pattern) => globToRegExp(pattern)),
    exclude: (scope.exclude ?? []).map((pattern) => globToRegExp(pattern)),
  };
}

function isInScope(relativePath: string, scope: CompiledScope): boolean {
  if (matchesAnyGlob(relativePath, scope.exclude)) return false;
  return scope.files === undefined || matchesAnyGlob(relativePath, scope.files);
}

/**
 * Whether an import matches a `forbiddenImport` pattern: the glob is tried against the
 * specifier as written and, for project files, the resolved path. A pattern without glob
 * syntax also matches subpaths of the module it names (`lodash` → `lodash/fp`).
 */
function matchesImportPattern(
  pattern: RegExp,
  rawPattern: string,
  specifier: string,
  resolvedPath: string | undefined,
): boolean {
  if (pattern.test(specifier)) return true;
  if (resolvedPath !== undefined && pattern.test(resolvedPath)) return true;
  return !hasGlobSyntax(rawPattern) && specifier.startsWith(`${rawPattern}/`);
}

function ruleIssue(
  rule: CustomRule,
  location: { readonly filePath?: string; readonly line?: number; readonly snippet?: string },
  details: string,
): AuditIssue {
  return {
    severity: rule.severity ?? defaultSeverity,
    message: `[${rule.id}] ${rule.message}`,
    details: `Custom rule: ${rule.id} (${rule.type})\n${details}`,
    ...(location.filePath === undefined ? {} : { filePath: location.filePath }),
    ...(location.line === undefined ? {} : { line: location.line }),
    ...(location.snippet === undefined ? {} : { snippet: location.snippet }),
    ...(rule.recommendation === undefined ? {} : { recommendation: rule.recommendation }),
  };
}

/** Splits file content into lines; a trailing newline does not start an extra, empty line. */
function splitLines(content: string): ReadonlyArray<string> {
  if (content === '') return [];
  const lines = content.split(/\r?\n/);
  return lines.at(-1) === '' ? lines.slice(0, -1) : lines;
}

function isMissingFileError(error: unknown): boolean {
  const code = (error as { readonly code?: unknown } | undefined)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

/**
 * Lists project files on disk matching a glob, independently of `context.files` — which holds
 * only the staged files in pre-commit mode. Returns project-relative POSIX paths.
 */
async function listProjectFiles(
  context: AuditContext,
  pattern: string,
): Promise<ReadonlyArray<string>> {
  return fastGlob(pattern, {
    cwd: context.projectRoot,
    dot: true,
    ignore: [...inventoryIgnorePatterns],
  });
}

/**
 * The import graph to check. Outside PR mode that is the shared project graph. In PR mode the
 * shared graph only knows the changed files, so an import of an unchanged file would stay
 * unresolved; a graph of the changed files is built that resolves against every source file.
 */
async function loadImportGraph(
  context: AuditContext,
  gitignoreFilter: GitignoreFilter,
): Promise<ProjectGraph> {
  if (!context.isPullRequestMode) return context.getProjectGraph();

  const extensionGlob = graphExtensions.map((extension) => extension.slice(1)).join(',');
  const inventory = await listProjectFiles(context, `**/*.{${extensionGlob}}`);
  return buildProjectGraph(context, {
    resolvableFiles: inventory.filter((file) => !gitignoreFilter.ignores(file)),
  });
}

/**
 * The path the change under review deleted (or renamed away) that would satisfy a required-file
 * rule, if any — so a missing required file can be attributed to the PR instead of being
 * treated as a pre-existing, project-level finding.
 */
async function findRemovedRequiredFile(
  context: AuditContext,
  rule: RequiredFileRule,
): Promise<string | undefined> {
  if (!context.isPullRequestMode) return undefined;

  const matcher = hasGlobSyntax(rule.path) ? globToRegExp(rule.path) : undefined;
  const isRequiredPath = (relativePath: string): boolean =>
    matcher === undefined
      ? relativePath === path.posix.normalize(rule.path)
      : matcher.test(relativePath);
  // Diff paths are relative to the git root (the monorepo root for a workspace).
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const toProjectPath = (diffPath: string): string =>
    path.relative(context.projectRoot, path.resolve(gitRoot, diffPath)).replaceAll('\\', '/');

  for (const change of parseDiffFileChanges(await context.getDiff())) {
    const removedPath = change.status === 'deleted' ? change.filePath : change.previousPath;
    if (removedPath !== undefined && isRequiredPath(toProjectPath(removedPath))) {
      return toProjectPath(removedPath);
    }
  }
  return undefined;
}

/**
 * Files a file-scoped rule inspects: the changed files in PR mode, every project file
 * otherwise, minus gitignored files. Without `files`, only source files are included (tests,
 * vendor directories and build output excluded); `exclude` always applies.
 */
async function filesInScope(
  rule: CustomRuleFileScope,
  context: AuditContext,
  gitignoreFilter: GitignoreFilter,
): Promise<ReadonlyArray<ScopedFile>> {
  const scope = compileScope(rule);
  let candidates: ReadonlyArray<string>;
  if (scope.files === undefined) {
    candidates = await filterSourceFiles(context, gitignoreFilter, defaultSourceExtensions);
  } else if (context.isPullRequestMode) {
    candidates = await context.getChangedFiles();
  } else {
    candidates = context.files;
  }

  return candidates
    .map((readPath) => ({
      readPath,
      relativePath: toRelativePosixPath(readPath, context.projectRoot),
    }))
    .filter(
      (file) => !gitignoreFilter.ignores(file.relativePath) && isInScope(file.relativePath, scope),
    );
}

/**
 * Reads a file in scope. A file that no longer exists (deleted in the PR under review) is
 * skipped; any other read error propagates, so the rule is reported as not checked instead of
 * silently passing.
 */
async function readFileIfPresent(
  context: AuditContext,
  filePath: string,
): Promise<string | undefined> {
  try {
    return await context.readFile(filePath);
  } catch (error) {
    if (isMissingFileError(error)) return undefined;
    throw error;
  }
}

/**
 * The candidate project path of a relative import the graph could not resolve (a stylesheet,
 * an asset, a missing file), so path-based patterns such as `src/legacy/**` still apply to it.
 */
function relativeImportPath(importerPath: string, specifier: string): string | undefined {
  if (!specifier.startsWith('.')) return undefined;
  return path.posix.normalize(path.posix.join(path.posix.dirname(importerPath), specifier));
}

async function checkForbiddenImport(
  rule: ForbiddenImportRule,
  getImportGraph: () => Promise<ProjectGraph>,
): Promise<ReadonlyArray<AuditIssue>> {
  const graph = await getImportGraph();
  const scope = compileScope(rule);
  const patterns = rule.imports.map((rawPattern) => ({
    rawPattern,
    pattern: globToRegExp(rawPattern),
  }));
  const isForbidden = (specifier: string, resolvedPath: string | undefined): boolean =>
    patterns.some(({ pattern, rawPattern }) =>
      matchesImportPattern(pattern, rawPattern, specifier, resolvedPath),
    );

  const issues: Array<AuditIssue> = [];
  const reportImport = (
    module: ProjectGraphModule,
    specifier: string,
    line: number,
    resolvedPath?: string,
  ): void => {
    issues.push(
      ruleIssue(
        rule,
        // The specifier is the snippet, so each forbidden import gets its own fingerprint.
        { filePath: module.filePath, line, snippet: `from '${specifier}'` },
        resolvedPath === undefined
          ? `Import: '${specifier}'`
          : `Import: '${specifier}' (${resolvedPath})`,
      ),
    );
  };

  for (const module of graph.modules.values()) {
    if (!isInScope(module.filePath, scope)) continue;
    for (const importEntry of module.imports) {
      if (isForbidden(importEntry.specifier, importEntry.resolvedPath)) {
        reportImport(module, importEntry.specifier, importEntry.line, importEntry.resolvedPath);
      }
    }
    for (const site of module.nonProjectImports ?? []) {
      const candidatePath = relativeImportPath(module.filePath, site.specifier);
      if (isForbidden(site.specifier, candidatePath)) {
        reportImport(module, site.specifier, site.line, candidatePath);
      }
    }
  }
  return issues;
}

async function checkForbiddenPattern(
  rule: ForbiddenPatternRule,
  context: AuditContext,
  gitignoreFilter: GitignoreFilter,
): Promise<ReadonlyArray<AuditIssue>> {
  const expression = new RegExp(rule.pattern, rule.flags);
  const issues: Array<AuditIssue> = [];

  for (const file of await filesInScope(rule, context, gitignoreFilter)) {
    const content = await readFileIfPresent(context, file.readPath);
    if (content === undefined) continue;

    for (const [index, line] of splitLines(content).entries()) {
      if (!expression.test(line)) continue;
      issues.push(
        ruleIssue(
          rule,
          {
            filePath: file.relativePath,
            line: index + 1,
            snippet: line.trim().slice(0, maxSnippetLength),
          },
          `Pattern: /${rule.pattern}/${rule.flags ?? ''}`,
        ),
      );
    }
  }
  return issues;
}

/** Whether `relativePath` is a regular file — a directory of that name does not count. */
async function isRegularFile(context: AuditContext, relativePath: string): Promise<boolean> {
  try {
    const stats = await fs.stat(path.resolve(context.projectRoot, relativePath));
    return stats.isFile();
  } catch (error: unknown) {
    // Only a missing path means "absent"; EACCES or I/O errors must surface as a failed check.
    if (isMissingFileError(error)) return false;
    throw error;
  }
}

async function checkRequiredFile(
  rule: RequiredFileRule,
  context: AuditContext,
): Promise<ReadonlyArray<AuditIssue>> {
  let doesExist: boolean;
  if (hasGlobSyntax(rule.path)) {
    const matches = await listProjectFiles(context, rule.path);
    doesExist = matches.length > 0;
  } else {
    doesExist = await isRegularFile(context, rule.path);
  }
  if (doesExist) return [];

  const removedPath = await findRemovedRequiredFile(context, rule);
  if (removedPath === undefined) {
    return [ruleIssue(rule, {}, `Required file: ${rule.path}`)];
  }
  return [
    {
      ...ruleIssue(rule, {}, `Required file: ${rule.path}\nRemoved by this change: ${removedPath}`),
      isIntroducedByChange: true,
    },
  ];
}

async function checkMaxFileLines(
  rule: MaxFileLinesRule,
  context: AuditContext,
  gitignoreFilter: GitignoreFilter,
): Promise<ReadonlyArray<AuditIssue>> {
  const issues: Array<AuditIssue> = [];

  for (const file of await filesInScope(rule, context, gitignoreFilter)) {
    const content = await readFileIfPresent(context, file.readPath);
    if (content === undefined) continue;

    const lineCount = splitLines(content).length;
    if (lineCount > rule.maxLines) {
      issues.push(
        ruleIssue(
          rule,
          { filePath: file.relativePath },
          `${lineCount.toString()} lines (limit ${rule.maxLines.toString()})`,
        ),
      );
    }
  }
  return issues;
}

/** What every rule check needs; the import graph is built at most once per aspect run. */
interface RuleEnvironment {
  readonly context: AuditContext;
  readonly gitignoreFilter: GitignoreFilter;
  readonly getImportGraph: () => Promise<ProjectGraph>;
}

async function checkRule(
  rule: CustomRule,
  environment: RuleEnvironment,
): Promise<ReadonlyArray<AuditIssue>> {
  const { context, gitignoreFilter } = environment;
  if (rule.type === 'forbiddenImport') {
    return checkForbiddenImport(rule, environment.getImportGraph);
  }
  if (rule.type === 'forbiddenPattern') {
    return checkForbiddenPattern(rule, context, gitignoreFilter);
  }
  if (rule.type === 'requiredFile') return checkRequiredFile(rule, context);
  return checkMaxFileLines(rule, context, gitignoreFilter);
}

/** Changed line ranges of the change under review, keyed by project-relative POSIX path. */
async function loadChangedLines(
  context: AuditContext,
): Promise<ReadonlyMap<string, ReadonlyArray<LineRange>>> {
  let diffText: string;
  try {
    diffText = await context.getDiff();
  } catch {
    return new Map();
  }
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const changedLines = new Map<string, ReadonlyArray<LineRange>>();
  for (const [diffPath, ranges] of extractChangedLineRangesByFile(diffText)) {
    const projectPath = path
      .relative(context.projectRoot, path.resolve(gitRoot, diffPath))
      .replaceAll('\\', '/');
    changedLines.set(projectPath, ranges);
  }
  return changedLines;
}

function isOnChangedLine(
  issue: AuditIssue,
  changedLines: ReadonlyMap<string, ReadonlyArray<LineRange>>,
): boolean {
  if (issue.filePath === undefined) return false;
  const ranges = changedLines.get(issue.filePath);
  if (ranges === undefined) return false;
  const { line } = issue;
  return line === undefined || ranges.some((range) => line >= range.start && line <= range.end);
}

/**
 * Applies the per-rule display cap. In PR mode violations on changed lines are listed first, so
 * the cap never hides a new violation behind pre-existing ones that diff awareness drops later.
 */
async function capRuleIssues(
  rule: CustomRule,
  ruleIssues: ReadonlyArray<AuditIssue>,
  context: AuditContext,
): Promise<ReadonlyArray<AuditIssue>> {
  if (ruleIssues.length <= maxIssuesPerRule) return ruleIssues;

  let ordered = ruleIssues;
  if (context.isPullRequestMode) {
    const changedLines = await loadChangedLines(context);
    ordered = [
      ...ruleIssues.filter((issue) => isOnChangedLine(issue, changedLines)),
      ...ruleIssues.filter((issue) => !isOnChangedLine(issue, changedLines)),
    ];
  }
  return [
    ...ordered.slice(0, maxIssuesPerRule),
    {
      severity: 'info',
      message: `[${rule.id}] ${(ruleIssues.length - maxIssuesPerRule).toString()} more violation(s) not listed`,
    },
  ];
}

function summarize(ruleCount: number, violatedCount: number, failedCount: number): string {
  const total = ruleCount.toString();
  const parts: Array<string> = [];
  if (violatedCount > 0)
    parts.push(`${violatedCount.toString()} of ${total} custom rule(s) violated`);
  if (failedCount > 0) parts.push(`${failedCount.toString()} of ${total} could not be checked`);
  return parts.length === 0 ? `All ${total} custom rule(s) pass.` : `${parts.join('; ')}.`;
}

function describeOutcome(
  ruleCount: number,
  violationCounts: ReadonlyArray<string>,
  failedRuleIds: ReadonlyArray<string>,
): string {
  const lines = [
    ...violationCounts,
    ...failedRuleIds.map((ruleId) => `- ${ruleId}: could not be checked`),
  ];
  return lines.length === 0
    ? `Checked ${ruleCount.toString()} custom rule(s) from .techauditrc.json.`
    : lines.join('\n');
}

/**
 * Checks the organisation-specific rules declared under `customRules` in `.techauditrc.json`:
 * forbidden imports (via the shared project graph), forbidden patterns, required files and
 * file-length limits. Rules need no plugin code; the aspect scores 100 when none are set.
 */
export class CustomRulesAspect implements AuditAspect {
  public readonly id = 'custom-rules' as AspectId;
  /** Path aliases come from the tsconfig chain, which may extend a config outside the project. */
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['compiler-config'];
  public readonly name = 'Custom Rules';
  /**
   * `requiredFile` rules look at files outside `context.files` (build output, gitignored
   * files), which the result cache does not hash, so a cached pass could outlive a deleted file.
   */
  public readonly isResultCacheable = false;

  public async run(context: AuditContext): Promise<AspectResult> {
    const rules = context.config.customRules ?? [];
    if (rules.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No custom rules configured.',
        details:
          'Add "customRules" to .techauditrc.json to enforce forbidden imports, forbidden patterns, required files or file-length limits.',
        issues: [],
      };
    }

    const gitignoreFilter = await createGitignoreFilter(context);
    let importGraph: Promise<ProjectGraph> | undefined;
    const environment: RuleEnvironment = {
      context,
      gitignoreFilter,
      // A failed build is shared too, so every import rule reports it as not checked.
      getImportGraph: async () => (importGraph ??= loadImportGraph(context, gitignoreFilter)),
    };
    const issues: Array<AuditIssue> = [];
    const violationCounts: Array<string> = [];
    const failedRuleIds: Array<string> = [];

    for (const rule of rules) {
      let ruleIssues: ReadonlyArray<AuditIssue>;
      try {
        ruleIssues = await checkRule(rule, environment);
      } catch (error) {
        issues.push({
          severity: 'high',
          message: `[${rule.id}] Custom rule could not be checked`,
          details: error instanceof Error ? error.message : String(error),
          isExecutionFailure: true,
        });
        failedRuleIds.push(rule.id);
        continue;
      }

      issues.push(...(await capRuleIssues(rule, ruleIssues, context)));
      if (ruleIssues.length > 0) {
        violationCounts.push(`- ${rule.id}: ${ruleIssues.length.toString()} violation(s)`);
      }
    }

    const penalty = issues.reduce(
      (total, issue) => total + (issue.isExecutionFailure ? 0 : severityPenalties[issue.severity]),
      0,
    );
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, 100 - penalty),
      summary: summarize(rules.length, violationCounts.length, failedRuleIds.length),
      details: describeOutcome(rules.length, violationCounts, failedRuleIds),
      issues,
    };
  }
}
