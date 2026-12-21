/**
 * Directories an audit never covers: dependencies, build output, VCS and editor metadata and
 * coverage reports. Shared by the project file collector and by diff-scope checks for files a
 * change deletes, which the collected file list no longer holds.
 */
export const defaultProjectIgnorePatterns: ReadonlyArray<string> = [
  '**/node_modules/**',
  '**/dist/**',
  '**/build/**',
  '**/.git/**',
  '**/coverage/**',
  '**/.idea/**',
  '**/.vscode/**',
];
