import {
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

function countLines(content: string): number {
  if (content === '') return 0;
  const lines = content.split(/\r?\n/);
  return lines.at(-1) === '' ? lines.length - 1 : lines.length;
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

async function tryReadFile(context: AuditContext, filePath: string): Promise<string | undefined> {
  try {
    return await context.readFile(filePath);
  } catch {
    return undefined;
  }
}

async function checkForbiddenImport(
  rule: ForbiddenImportRule,
  context: AuditContext,
): Promise<ReadonlyArray<AuditIssue>> {
  const graph = await context.getProjectGraph();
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
        { filePath: module.filePath, line },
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
    for (const externalImport of module.externalImports ?? []) {
      if (isForbidden(externalImport.specifier, undefined)) {
        reportImport(module, externalImport.specifier, externalImport.line);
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
    const content = await tryReadFile(context, file.readPath);
    if (content === undefined) continue;

    for (const [index, line] of content.split(/\r?\n/).entries()) {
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

async function checkRequiredFile(
  rule: RequiredFileRule,
  context: AuditContext,
): Promise<ReadonlyArray<AuditIssue>> {
  let doesExist: boolean;
  if (hasGlobSyntax(rule.path)) {
    const pattern = globToRegExp(rule.path);
    doesExist = context.files.some((file) =>
      pattern.test(toRelativePosixPath(file, context.projectRoot)),
    );
  } else {
    doesExist = await context.fileExists(rule.path);
  }
  return doesExist ? [] : [ruleIssue(rule, {}, `Required file: ${rule.path}`)];
}

async function checkMaxFileLines(
  rule: MaxFileLinesRule,
  context: AuditContext,
  gitignoreFilter: GitignoreFilter,
): Promise<ReadonlyArray<AuditIssue>> {
  const issues: Array<AuditIssue> = [];

  for (const file of await filesInScope(rule, context, gitignoreFilter)) {
    const content = await tryReadFile(context, file.readPath);
    if (content === undefined) continue;

    const lineCount = countLines(content);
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

async function checkRule(
  rule: CustomRule,
  context: AuditContext,
  gitignoreFilter: GitignoreFilter,
): Promise<ReadonlyArray<AuditIssue>> {
  if (rule.type === 'forbiddenImport') return checkForbiddenImport(rule, context);
  if (rule.type === 'forbiddenPattern') {
    return checkForbiddenPattern(rule, context, gitignoreFilter);
  }
  if (rule.type === 'requiredFile') return checkRequiredFile(rule, context);
  return checkMaxFileLines(rule, context, gitignoreFilter);
}

/**
 * Checks the organisation-specific rules declared under `customRules` in `.techauditrc.json`:
 * forbidden imports (via the shared project graph), forbidden patterns, required files and
 * file-length limits. Rules need no plugin code; the aspect scores 100 when none are set.
 */
export class CustomRulesAspect implements AuditAspect {
  public readonly id = 'custom-rules' as AspectId;
  public readonly name = 'Custom Rules';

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
    const issues: Array<AuditIssue> = [];
    const violationCounts: Array<string> = [];

    for (const rule of rules) {
      let ruleIssues: ReadonlyArray<AuditIssue>;
      try {
        ruleIssues = await checkRule(rule, context, gitignoreFilter);
      } catch (error) {
        issues.push({
          severity: 'high',
          message: `[${rule.id}] Custom rule could not be checked`,
          details: error instanceof Error ? error.message : String(error),
          isExecutionFailure: true,
        });
        continue;
      }

      issues.push(...ruleIssues.slice(0, maxIssuesPerRule));
      if (ruleIssues.length > maxIssuesPerRule) {
        issues.push({
          severity: 'info',
          message: `[${rule.id}] ${(ruleIssues.length - maxIssuesPerRule).toString()} more violation(s) not listed`,
        });
      }
      if (ruleIssues.length > 0) {
        violationCounts.push(`- ${rule.id}: ${ruleIssues.length.toString()} violation(s)`);
      }
    }

    const penalty = issues.reduce(
      (total, issue) => total + (issue.isExecutionFailure ? 0 : severityPenalties[issue.severity]),
      0,
    );
    const violatedRuleCount = violationCounts.length;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, 100 - penalty),
      summary:
        violatedRuleCount === 0
          ? `All ${rules.length.toString()} custom rule(s) pass.`
          : `${violatedRuleCount.toString()} of ${rules.length.toString()} custom rule(s) violated.`,
      details:
        violatedRuleCount === 0
          ? `Checked ${rules.length.toString()} custom rule(s) from .techauditrc.json.`
          : violationCounts.join('\n'),
      issues,
    };
  }
}
