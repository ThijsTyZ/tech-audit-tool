import path from 'path';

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
  isSourceFile(file: string): boolean {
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
      dirname.includes('/tests/') ||
      dirname.includes('/__tests__/')
    ) {
      return false;
    }

    // 4. Exclude vendor, public, and third-party directories
    const pathParts = file.split(path.sep);
    const ignoredDirectories = [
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
    ];

    if (pathParts.some((part) => ignoredDirectories.includes(part.toLowerCase()))) {
      return false;
    }

    return true;
  },
};
