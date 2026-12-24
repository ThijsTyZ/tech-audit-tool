import path from 'node:path';

import {
  type AspectCacheInput,
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

const sourceExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];

/** Patterns for dependency names that are legitimately unused in source imports. */
const ignoredDepPatterns: ReadonlyArray<RegExp> = [
  /^@types\//,
  /^typescript$/,
  /^eslint/,
  /^prettier/,
  /^husky$/,
  /^lint-staged$/,
  /^vitest/,
  /^@vitest\//,
  /^jest/,
  /^ts-node$/,
  /^tsconfig/,
  /^@swc\//,
  /^babel/,
  /^@babel\//,
];

interface ExportEntry {
  readonly name: string;
  readonly filePath: string;
  readonly line: number;
}

interface PackageJson {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
  readonly peerDependencies?: Readonly<Record<string, string>>;
  readonly scripts?: Readonly<Record<string, string>>;
}

function isIndexFile(filePath: string): boolean {
  const base = path.basename(filePath, path.extname(filePath));
  return base === 'index';
}

/**
 * Extracts the original (source) names from all named import statements.
 * For `import { foo as bar } from '...'`, returns `'foo'` (the export name being imported).
 */
function extractImportedNames(content: string): ReadonlyArray<string> {
  const result: Array<string> = [];

  for (const match of content.matchAll(/import\s+(?:type\s+)?\{([^}]+)\}/g)) {
    const names = match[1] ?? '';
    for (const item of names.split(',')) {
      // Strip optional leading `type` keyword for inline type imports: `import { type Foo }`
      const specifier = item.trim().replace(/^type\s+/, '');
      const originalName = specifier.split(/\sas\s/, 1)[0]?.trim();
      if (originalName !== undefined && /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(originalName)) {
        result.push(originalName);
      }
    }
  }

  return result;
}

function getRootPackageName(packagePath: string): string {
  if (packagePath.startsWith('@')) {
    const parts = packagePath.split('/');
    return `${parts[0] ?? ''}/${parts[1] ?? ''}`;
  }
  return packagePath.split('/', 1)[0] ?? packagePath;
}

/**
 * Extracts the root package names (e.g. `react`, `@scope/pkg`) from
 * `import … from '…'`, side-effect-only `import '…'`, `require('…')`, and
 * dynamic `import('…')` expressions.
 * Relative imports (starting with `.`) are excluded.
 */
function extractImportedPackages(content: string): ReadonlyArray<string> {
  const result: Array<string> = [];

  const addImportedPackage = (packagePath: string | undefined): void => {
    if (packagePath === undefined || packagePath === '') {
      return;
    }
    result.push(getRootPackageName(packagePath));
  };

  // Static imports: import ... from 'package'
  for (const match of content.matchAll(/from\s+['"]([^'"./][^'"]*)['"]/g)) {
    addImportedPackage(match[1]);
  }

  // CommonJS requires: require('package')
  for (const match of content.matchAll(/require\(['"]([^'"./][^'"]*)['"]\)/g)) {
    addImportedPackage(match[1]);
  }

  // Side-effect-only imports: import 'package';
  for (const match of content.matchAll(/import\s+['"]([^'"./][^'"]*)['"]/g)) {
    addImportedPackage(match[1]);
  }

  // Dynamic imports: import('package')
  for (const match of content.matchAll(/import\(\s*['"]([^'"./][^'"]*)['"]\s*\)/g)) {
    addImportedPackage(match[1]);
  }
  return result;
}

/**
 * Returns true when the trimmed line is a complete single-line `return` or `throw` statement
 * (i.e. ends with a semicolon), making subsequent sibling code unreachable.
 */
function isTerminalStatement(trimmed: string): boolean {
  return /^return(?:\s.+)?;$/.test(trimmed) || /^throw\s.+;$/.test(trimmed);
}

/**
 * Scans forward from `startIndex` for the next non-empty, non-comment line.
 * Returns its 1-based line number and trimmed content if it appears to be
 * unreachable (at the same or deeper indent than `returnIndent`), or `null`
 * if the code is reachable / cannot be determined.
 */
function findNextCodeLine(
  lines: ReadonlyArray<string>,
  startIndex: number,
  returnIndent: number,
): { readonly lineNumber: number; readonly content: string } | null {
  for (let index = startIndex; index < lines.length; index++) {
    const line = lines[index] ?? '';
    const trimmed = line.trim();

    if (!trimmed) continue;

    // Skip comment-only lines and continue scanning for the next code line
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    const indent = line.length - line.trimStart().length;

    // Left the enclosing block
    if (indent < returnIndent) return null;

    if (indent === returnIndent) {
      // Closing punctuation and control-flow continuations are NOT unreachable
      if (
        trimmed.startsWith('}') ||
        trimmed.startsWith(')') ||
        /^case\s/.test(trimmed) ||
        trimmed === 'default:' ||
        trimmed.startsWith('else') ||
        /^\w[\w$]*\s*:$/.test(trimmed) // labelled statement
      ) {
        return null;
      }
      return { lineNumber: index + 1, content: trimmed };
    }

    // Deeper indent — still inside the same block, so unreachable
    return { lineNumber: index + 1, content: trimmed };
  }
  return null;
}

function findUnreachableCodeInFile(filePath: string, content: string): ReadonlyArray<AuditIssue> {
  const lines = content.split('\n');
  const issues: Array<AuditIssue> = [];

  for (const [lineIndex, line] of lines.entries()) {
    const trimmed = line.trim();
    if (!trimmed || !isTerminalStatement(trimmed)) continue;

    const indent = line.length - line.trimStart().length;
    const unreachable = findNextCodeLine(lines, lineIndex + 1, indent);

    if (unreachable !== null) {
      issues.push({
        severity: 'medium',
        message: 'Unreachable code detected after return/throw statement',
        filePath,
        line: unreachable.lineNumber,
        snippet: unreachable.content.slice(0, 80),
        recommendation: 'Remove or relocate code that follows a return/throw statement.',
      });
    }
  }

  return issues;
}

export class DeadCodeAspect implements AuditAspect {
  public readonly id = 'dead-code' as AspectId;
  /** Path aliases come from the tsconfig chain, which may extend a config outside the project. */
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['compiler-config'];
  public readonly name = 'Dead Code Detection';

  public async run(context: AuditContext): Promise<AspectResult> {
    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

    // Include test files so that exports consumed only by tests are not flagged as unused.
    // Apply gitignore filtering here to avoid counting ignored/generated files.
    const allFiles = context.files
      .filter((file) => sourceExtensions.some((extension) => file.endsWith(extension)))
      .filter((file) => !gitignoreFilter.ignores(toRelativePosixPath(file, context.projectRoot)));

    const fileContentCache = new Map<string, string>();

    // context typically comes from a constructor whose methods live on its
    // prototype rather than as own properties, so spreading it below only
    // copies data fields — any method not re-declared here silently becomes
    // undefined. readFile is overridden for caching; getProjectGraph (used by
    // detectUnusedExports) must be forwarded explicitly for the same reason.
    const cachedContext: AuditContext = {
      ...context,
      async readFile(filePath: string): Promise<string> {
        const cachedContent = fileContentCache.get(filePath);
        if (cachedContent !== undefined) {
          return cachedContent;
        }

        const content = await context.readFile(filePath);
        fileContentCache.set(filePath, content);
        return content;
      },
      getProjectGraph: () => context.getProjectGraph(),
    };

    const [unreachableIssues, unusedExportIssues, unusedDepIssues] = await Promise.all([
      this.detectUnreachableCode(cachedContext, sourceFiles),
      this.detectUnusedExports(cachedContext, allFiles),
      this.detectUnusedDependencies(cachedContext, allFiles),
    ]);

    const allIssues = [...unreachableIssues, ...unusedExportIssues, ...unusedDepIssues];
    const score = Math.max(
      0,
      100 -
        unreachableIssues.length * 5 -
        unusedExportIssues.length * 3 -
        unusedDepIssues.length * 5,
    );

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length === 0
          ? 'No dead code detected.'
          : `Found ${allIssues.length.toString()} dead code issue(s).`,
      details:
        `Scanned ${sourceFiles.length.toString()} source files. ` +
        `Found ${unreachableIssues.length.toString()} unreachable code block(s), ` +
        `${unusedExportIssues.length.toString()} unused export(s), and ` +
        `${unusedDepIssues.length.toString()} unused package dependencies.`,
      issues: allIssues,
    };
  }

  private async detectUnreachableCode(
    context: AuditContext,
    files: ReadonlyArray<string>,
  ): Promise<Array<AuditIssue>> {
    const issues: Array<AuditIssue> = [];
    for (const file of files) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        issues.push(...findUnreachableCodeInFile(relativePath, content));
      } catch {
        // Ignore read errors
      }
    }
    return issues;
  }

  private async detectUnusedExports(
    context: AuditContext,
    allFiles: ReadonlyArray<string>,
  ): Promise<Array<AuditIssue>> {
    // The shared graph excludes test files, so its exports already match the
    // "non-index source files" scope this check has always used.
    const graph = await context.getProjectGraph();
    const exportEntries: Array<ExportEntry> = [];
    for (const module of graph.modules.values()) {
      if (isIndexFile(module.filePath)) continue;
      for (const exportEntry of module.exports) {
        // Default exports all share the name 'default', so name-based usage
        // matching can't tell them apart; skip them to match the previous
        // detector's behavior of never flagging default exports as unused.
        if (exportEntry.name === 'default') continue;
        exportEntries.push({ ...exportEntry, filePath: module.filePath });
      }
    }

    if (exportEntries.length === 0) return [];

    // Collect all imported names from every file (including test files, which
    // the graph doesn't cover) so exports consumed only by tests aren't flagged.
    const allImportedNames = new Set<string>();
    for (const file of allFiles) {
      try {
        const content = await context.readFile(file);
        for (const name of extractImportedNames(content)) {
          allImportedNames.add(name);
        }
      } catch {
        // Ignore read errors
      }
    }

    const issues: Array<AuditIssue> = [];
    for (const entry of exportEntries) {
      if (!allImportedNames.has(entry.name)) {
        issues.push({
          severity: 'low',
          message: `Unused export: '${entry.name}' is exported but never imported`,
          filePath: entry.filePath,
          line: entry.line,
          recommendation:
            'Remove unused exports to reduce bundle size and improve maintainability.',
        });
      }
    }

    return issues;
  }

  private async detectUnusedDependencies(
    context: AuditContext,
    allFiles: ReadonlyArray<string>,
  ): Promise<Array<AuditIssue>> {
    let packageJson: PackageJson;
    try {
      const content = await context.readFile('package.json');
      packageJson = JSON.parse(content) as PackageJson;
    } catch {
      return [];
    }

    const allDependencies = [
      ...Object.keys(packageJson.dependencies ?? {}),
      ...Object.keys(packageJson.devDependencies ?? {}),
    ];

    if (allDependencies.length === 0) return [];

    // Build the set of packages actually referenced in source files
    const usedPackages = new Set<string>();
    for (const file of allFiles) {
      try {
        const content = await context.readFile(file);
        for (const packageName of extractImportedPackages(content)) {
          usedPackages.add(packageName);
        }
      } catch {
        // Ignore read errors
      }
    }

    // Also treat packages mentioned in npm scripts as used
    const scriptContent = Object.values(packageJson.scripts ?? {}).join(' ');

    const issues: Array<AuditIssue> = [];
    for (const dependencyName of allDependencies) {
      if (ignoredDepPatterns.some((pattern) => pattern.test(dependencyName))) continue;

      const rootName = getRootPackageName(dependencyName);
      const isUsedInCode = usedPackages.has(rootName) || usedPackages.has(dependencyName);
      const isUsedInScripts =
        scriptContent.includes(dependencyName) || scriptContent.includes(rootName);

      if (!isUsedInCode && !isUsedInScripts) {
        issues.push({
          severity: 'low',
          filePath: 'package.json',
          message: `Unused dependency: '${dependencyName}' is listed in package.json but never imported`,
          recommendation: `Remove unused dependencies with \`npm uninstall ${dependencyName}\`.`,
        });
      }
    }

    return issues;
  }
}
