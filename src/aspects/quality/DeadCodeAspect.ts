import path from 'node:path';

import {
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

const exportKeywords = new Set([
  'function',
  'class',
  'const',
  'let',
  'var',
  'interface',
  'type',
  'enum',
]);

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

function addBraceExports(
  line: string,
  lineIndex: number,
  seen: Set<string>,
): ReadonlyArray<{ readonly name: string; readonly line: number }> {
  const braceContent = /\{([^}]{1,500})\}/.exec(line)?.[1];
  if (braceContent === undefined) return [];
  const entries: Array<{ readonly name: string; readonly line: number }> = [];
  for (const item of braceContent.split(',')) {
    const parts = item.trim().split(/\s+as\s+/);
    const localName = parts[0]?.trim();
    const exportedNameRaw = parts[1]?.trim();
    const exportedName =
      exportedNameRaw !== undefined && exportedNameRaw !== 'default' ? exportedNameRaw : undefined;
    const candidateName = exportedName ?? localName;
    if (
      candidateName !== undefined &&
      /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(candidateName) &&
      !seen.has(candidateName)
    ) {
      seen.add(candidateName);
      entries.push({ name: candidateName, line: lineIndex + 1 });
    }
  }
  return entries;
}

function extractKeywordExportName(
  line: string,
  tokenMatch: RegExpExecArray,
  lineIndex: number,
  seen: Set<string>,
): ReadonlyArray<{ readonly name: string; readonly line: number }> {
  const keyword = tokenMatch[1];
  if (keyword === undefined || !exportKeywords.has(keyword)) return [];

  const afterExport = line.slice(tokenMatch.index + tokenMatch[0].length);

  // Handle: export type { Foo, Bar } — brace form of type export
  if (keyword === 'type' && afterExport.trimStart().startsWith('{')) {
    return addBraceExports(line, lineIndex, seen);
  }

  const nameMatch = /^[\s*]*([A-Za-z_$][A-Za-z0-9_$]*)/.exec(afterExport);
  if (nameMatch?.[1] !== undefined && !seen.has(nameMatch[1])) {
    seen.add(nameMatch[1]);
    return [{ name: nameMatch[1], line: lineIndex + 1 }];
  }

  return [];
}

/**
 * Extracts named export identifiers from source file content.
 * Skips re-exports (`export { foo } from '...'`) and default exports.
 */
function extractNamedExports(
  content: string,
): ReadonlyArray<{ readonly name: string; readonly line: number }> {
  const result: Array<{ name: string; line: number }> = [];
  const seen = new Set<string>();

  for (const [lineIndex, line] of content.split('\n').entries()) {
    if (!line.startsWith('export ') && !line.startsWith('export{')) continue;

    // Skip re-exports: export { ... } from '...' or export * from '...'
    if (/\bfrom\s*['"]/.test(line)) continue;

    // Match: export [async|abstract] keyword identifier
    const tokenMatch = /^export\s+(?:(?:async|abstract)\s+)*(\w+)/.exec(line);
    if (tokenMatch?.[1] !== undefined) {
      result.push(...extractKeywordExportName(line, tokenMatch, lineIndex, seen));
      continue;
    }

    // export { name1, name2 as alias } — exclude re-exports with `from`
    result.push(...addBraceExports(line, lineIndex, seen));
  }

  return result;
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
      const originalName = specifier.split(/\s+as\s+/)[0]?.trim();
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
  return packagePath.split('/')[0] ?? packagePath;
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
  return /^return(?:\s+.+)?;$/.test(trimmed) || /^throw\s+.+;$/.test(trimmed);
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
    };

    const [unreachableIssues, unusedExportIssues, unusedDepIssues] = await Promise.all([
      this.detectUnreachableCode(cachedContext, sourceFiles),
      this.detectUnusedExports(cachedContext, sourceFiles, allFiles),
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
    sourceFiles: ReadonlyArray<string>,
    allFiles: ReadonlyArray<string>,
  ): Promise<Array<AuditIssue>> {
    // Collect named exports from non-index source files
    const exportEntries: Array<ExportEntry> = [];
    for (const file of sourceFiles) {
      if (isIndexFile(file)) continue;
      try {
        const content = await context.readFile(file);
        for (const entry of extractNamedExports(content)) {
          exportEntries.push({ ...entry, filePath: file });
        }
      } catch {
        // Ignore read errors
      }
    }

    if (exportEntries.length === 0) return [];

    // Collect all imported names from every file (including test files)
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
          filePath: toRelativePosixPath(entry.filePath, context.projectRoot),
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
