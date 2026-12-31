import ignore from 'ignore';
import fs from 'node:fs';
import path from 'node:path';

import { type AuditContext } from '../types';

export type GitignoreFilter = ReturnType<typeof ignore>;

/**
 * Utility to filter files for auditing.
 * It provides methods to distinguish between "real" source code and
 * generated, minified, or third-party code that shouldn't be subject
 * to standard code quality audits.
 */
/**
 * Common directories that should be ignored by both programmatic filters and glob-based tools (like ESLint).
 */
export const ignoredDirectories = [
  'node_modules',
  'dist',
  'build',
  'coverage',
  'public',
  'docs',
  'vendor',
  'external',
  'third_party',
  'local_modules',
  '.git',
  '.next',
  '.angular',
  '.nuxt',
  '.output',
  '.svelte-kit',
  '.docusaurus',
  '.astro',
  '.cache',
  '.turbo',
  '.vercel',
  '.temp',
  '.tmp',
  'out',
  'docker',
  'scripts',
  'config',
  'configs',
] satisfies ReadonlyArray<string>;

/**
 * Directories whose names only mark non-source code, not unserved files: static assets
 * legitimately live under them (`public/`, `public/scripts/`, `public/docs/`).
 */
const servableDirectories: ReadonlySet<string> = new Set([
  'public',
  'docs',
  'docker',
  'scripts',
  'config',
  'configs',
]);

/**
 * Directories asset scans skip: build output, caches and vendor code, but not ordinary
 * directories static assets are served from.
 */
export const assetIgnoredDirectories: ReadonlySet<string> = new Set(
  ignoredDirectories.filter((directory) => !servableDirectories.has(directory)),
);

/**
 * Common glob patterns for ignoring files that aren't primary source code.
 */
export const defaultIgnoreGlobs = [
  ...ignoredDirectories.map((directory) => `**/${directory}/**`),
  '**/*.min.js',
  '**/*.min.ts',
  '**/*.bundle.js',
  '**/*.d.ts',
  '**/*.test.{ts,tsx,js,jsx}',
  '**/*.test-d.ts',
  '**/*.spec.{ts,tsx,js,jsx}',
  '**/__tests__/**',
  '**/__mocks__/**',
  '**/__snapshots__/**',
  '**/.storybook/**',
  '**/.vscode/**',
  '**/.idea/**',
  '**/.github/**',
  '**/.husky/**',
  '**/.git/**',
  '**/archived/**',
  '**/reports/**',
  '**/notebook/**',
  '**/import/**',
] as const;

/**
 * Resolves standard ignore patterns for ESLint and analysis tools by combining
 * default framework/build ignore globs, the project's .gitignore file, and monorepo workspace isolation.
 */
export async function getAuditIgnorePatterns(context: AuditContext): Promise<Array<string>> {
  const { projectRoot } = context;
  let gitignorePatterns: Array<string> = [];
  try {
    const gitignorePath = path.join(projectRoot, '.gitignore');
    if (fs.existsSync(gitignorePath)) {
      const gitignoreContent = await fs.promises.readFile(gitignorePath, 'utf8');
      gitignorePatterns = gitignoreContent
        .split('\n')
        .map((line: string) => line.trim())
        .filter((line: string) => line && !line.startsWith('#') && !line.startsWith('!'));
    }
  } catch {
    // .gitignore doesn't exist or can't be read, that's okay
  }

  const workspaceIgnorePatterns = (context.workspacePaths ?? []).map(
    (pathString: string) => `${pathString}/**`,
  );

  return [...new Set([...defaultIgnoreGlobs, ...gitignorePatterns, ...workspaceIgnorePatterns])];
}

/**
 * Utility to filter files for auditing.
 * It provides methods to distinguish between "real" source code and
 * generated, minified, or third-party code that shouldn't be subject
 * to standard code quality audits.
 */
export const fileFilters = {
  /**
   * Returns true if a file should be considered "Source Code" for quality audits.
   * Excludes minified files, test files, mocks, stories, and vendor directories.
   */
  isSourceFile(file: string, includedIgnoredDirectories: ReadonlyArray<string> = []): boolean {
    const filename = path.basename(file).toLowerCase();
    const dirname = path.dirname(file).toLowerCase();

    // 1. Extensions are handled by the caller (e.g. .ts, .js)

    // 2. Exclude minified, bundled, or declaration files
    if (
      filename.endsWith('.min.js') ||
      filename.endsWith('.min.ts') ||
      filename.endsWith('.bundle.js') ||
      filename.endsWith('.d.ts')
    ) {
      return false;
    }

    // 3. Exclude test-related files
    if (
      filename.includes('.test.') ||
      filename.includes('.spec.') ||
      filename.includes('.mock.') ||
      filename.includes('.stories.') ||
      dirname.split(path.sep).some((part) => ['tests', '__tests__'].includes(part))
    ) {
      return false;
    }

    // 4. Exclude vendor, public, and third-party directories
    const pathParts = file.split(path.sep);

    const includedDirectories = new Set(
      includedIgnoredDirectories.map((directory) => directory.toLowerCase()),
    );
    if (
      pathParts.some((part) => {
        const lowerCasePart = part.toLowerCase();
        return (
          ignoredDirectories.includes(lowerCasePart) && !includedDirectories.has(lowerCasePart)
        );
      })
    ) {
      return false;
    }

    return true;
  },
};

/**
 * Creates an ignore instance populated with rules from the project's .gitignore file.
 * Use this to filter out gitignored files before auditing them.
 */
export async function createGitignoreFilter(context: AuditContext): Promise<GitignoreFilter> {
  const ig = ignore();
  try {
    if (await context.fileExists('.gitignore')) {
      const gitignoreContent = await context.readFile('.gitignore');
      ig.add(gitignoreContent);
    }
  } catch {
    // Ignore errors reading .gitignore
  }
  return ig;
}

/**
 * Normalizes a file path to a project-root-relative, POSIX-style path suitable
 * for use with the `ignore` library. Absolute paths are made relative to the
 * project root; path separators are converted to forward slashes on Windows.
 */
export function toRelativePosixPath(filePath: string, projectRoot: string): string {
  const relativePath = path.isAbsolute(filePath) ? path.relative(projectRoot, filePath) : filePath;
  return relativePath.replaceAll('\\', '/');
}

/**
 * Returns source files from the context, filtered by gitignore rules, file extensions,
 * and standard source-file checks (excludes test files, vendor dirs, minified files, etc.).
 * Aspects that must look inside normally ignored directories (e.g. SDK initialization in
 * `src/config/`) can re-include those via `includedIgnoredDirectories`.
 */
export async function filterSourceFiles(
  context: AuditContext,
  gitignoreFilter: GitignoreFilter,
  extensions: ReadonlyArray<string>,
  includedIgnoredDirectories: ReadonlyArray<string> = [],
): Promise<ReadonlyArray<string>> {
  const baseFiles = context.isPullRequestMode ? await context.getChangedFiles() : context.files;
  return baseFiles.filter((file) => {
    const relativePosixPath = toRelativePosixPath(file, context.projectRoot);
    return (
      !gitignoreFilter.ignores(relativePosixPath) &&
      extensions.some((extension) => file.endsWith(extension)) &&
      fileFilters.isSourceFile(file, includedIgnoredDirectories)
    );
  });
}
