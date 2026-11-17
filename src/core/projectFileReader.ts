import fs from 'node:fs/promises';
import path from 'node:path';

import { execGit } from './AuditContext';

/**
 * Reads a project file by absolute path, as UTF-8. Throws an error with `code: 'ENOENT'` when
 * the file does not exist, like `fs.readFile`.
 */
export type ProjectFileReader = (filePath: string) => Promise<string>;

/** Reads files from the working tree. */
export const readFromWorkingTree: ProjectFileReader = async (filePath) =>
  fs.readFile(filePath, 'utf8');

/** True when the error says the file does not exist (from either reader). */
export function isFileNotFoundError(error: unknown): boolean {
  return (error as { readonly code?: unknown } | undefined)?.code === 'ENOENT';
}

class FileNotInCommitError extends Error {
  public override readonly name = 'FileNotInCommitError';
  public readonly code = 'ENOENT';

  public constructor(filePath: string, commit: string) {
    super(`${filePath} does not exist in commit ${commit}`);
  }
}

/**
 * Reads files as they are in `commit` instead of in the working tree, so a PR cannot change
 * the configuration it is gated with. Files inside the repository are read with
 * `git show <commit>:<path>`; files outside it (an absolute path to a shared file) and
 * installed packages under `node_modules` are not part of any commit and are read from disk.
 */
export async function createCommitFileReader(
  projectRoot: string,
  commit: string,
): Promise<ProjectFileReader> {
  const topLevelOutput = await execGit(projectRoot, ['rev-parse', '--show-toplevel']);
  const repositoryRoot = topLevelOutput.trim();
  // git prints the real path; compare against the real project root (macOS /var → /private/var).
  const realProjectRoot = await fs.realpath(projectRoot);

  return async (filePath) => {
    const projectRelativePath = path.relative(projectRoot, path.resolve(filePath));
    const repositoryRelativePath = path.relative(
      repositoryRoot,
      path.join(realProjectRoot, projectRelativePath),
    );
    const segments = repositoryRelativePath.split(path.sep);
    const isOutsideRepository =
      repositoryRelativePath.startsWith('..') || path.isAbsolute(repositoryRelativePath);
    if (isOutsideRepository || segments.includes('node_modules')) {
      return readFromWorkingTree(filePath);
    }

    try {
      return await execGit(repositoryRoot, ['show', `${commit}:${segments.join('/')}`]);
    } catch {
      throw new FileNotInCommitError(repositoryRelativePath, commit);
    }
  };
}
