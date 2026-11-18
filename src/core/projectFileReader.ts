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

/** Symlinks followed per read before giving up; guards against link cycles. */
const maximumSymlinkHops = 8;

/** The mode `git ls-tree` prints for a symlink. */
const symlinkMode = '120000';

/** Where a file has to be read from, relative to the repository root. */
type FileLocation =
  | { readonly kind: 'repository'; readonly repositoryPath: string }
  | { readonly kind: 'disk'; readonly absolutePath: string };

/**
 * Reads files as they are in `commit` instead of in the working tree, so a PR cannot change
 * the configuration it is gated with. Files inside the repository are read with
 * `git show <commit>:<path>`, following symlinks inside the commit. Files outside the
 * repository (an absolute path to a shared file) are not part of any commit and are read from
 * disk, and so are installed packages under `node_modules` — unless the reviewed tree tracks
 * them or a directory on their path (a committed symlink), because then the PR could have
 * committed them.
 */
export async function createCommitFileReader(
  projectRoot: string,
  commit: string,
): Promise<ProjectFileReader> {
  const topLevelOutput = await execGit(projectRoot, ['rev-parse', '--show-toplevel']);
  const repositoryRoot = topLevelOutput.trim();
  // git prints the real path; compare against the real project root (macOS /var → /private/var).
  const realProjectRoot = await fs.realpath(projectRoot);

  const locate = (absolutePath: string): FileLocation => {
    const relativePath = path.relative(repositoryRoot, absolutePath);
    const segments = relativePath.split(path.sep);
    // A real parent segment, not a name that merely starts with '..' (like '..policies').
    const isOutsideRepository = segments[0] === '..' || path.isAbsolute(relativePath);
    return isOutsideRepository
      ? { kind: 'disk', absolutePath }
      : { kind: 'repository', repositoryPath: segments.join('/') };
  };

  const isIndexEntry = async (repositoryPath: string): Promise<boolean> => {
    try {
      await execGit(repositoryRoot, ['cat-file', '-e', `:${repositoryPath}`]);
      return true;
    } catch {
      return false;
    }
  };

  /**
   * True when the path, or any directory on the way to it, is tracked by the checked-out tree.
   * An ancestor is tracked when the PR committed it as a symlink (`node_modules/org-policy ->
   * ../policies`), which would otherwise make PR-controlled files look installed.
   */
  const isTrackedInWorkingTree = async (repositoryPath: string): Promise<boolean> => {
    const segments = repositoryPath.split('/');
    for (let length = 1; length <= segments.length; length += 1) {
      if (await isIndexEntry(segments.slice(0, length).join('/'))) {
        return true;
      }
    }
    return false;
  };

  const readFromCommit = async (repositoryPath: string, hops: number): Promise<string> => {
    const entry = await execGit(repositoryRoot, ['ls-tree', commit, '--', repositoryPath]);
    if (entry.trim() === '') {
      throw new FileNotInCommitError(repositoryPath, commit);
    }
    const content = await execGit(repositoryRoot, ['show', `${commit}:${repositoryPath}`]);
    if (!entry.startsWith(symlinkMode)) {
      return content;
    }
    if (hops >= maximumSymlinkHops) {
      throw new FileNotInCommitError(repositoryPath, commit);
    }
    // The link target as the commit has it, never as the working tree has it.
    const target = path.resolve(
      repositoryRoot,
      path.dirname(repositoryPath.split('/').join(path.sep)),
      content,
    );
    const location = locate(target);
    return location.kind === 'disk'
      ? readFromWorkingTree(location.absolutePath)
      : readFromCommit(location.repositoryPath, hops + 1);
  };

  return async (filePath) => {
    const projectRelativePath = path.relative(projectRoot, path.resolve(filePath));
    const location = locate(path.join(realProjectRoot, projectRelativePath));
    if (location.kind === 'disk') {
      return readFromWorkingTree(filePath);
    }

    const isInstalledPackage = location.repositoryPath.split('/').includes('node_modules');
    if (isInstalledPackage && !(await isTrackedInWorkingTree(location.repositoryPath))) {
      return readFromWorkingTree(filePath);
    }

    try {
      return await readFromCommit(location.repositoryPath, 0);
    } catch (error) {
      if (isFileNotFoundError(error)) {
        throw error;
      }
      throw new FileNotInCommitError(location.repositoryPath, commit);
    }
  };
}
