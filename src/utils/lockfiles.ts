import fs from 'node:fs/promises';
import path from 'node:path';

import { type AuditContext } from '../types';

export type LockfileType = 'npm' | 'yarn' | 'pnpm';

const missingFileErrorCodes: ReadonlySet<string> = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);

function isMissingFileError(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    typeof error.code === 'string' &&
    missingFileErrorCodes.has(error.code)
  );
}

export interface LockfileInfo {
  readonly type: LockfileType;
  readonly fileName: string;
  readonly content: string;
  readonly isInMonorepoRoot: boolean;
  // Path of the project relative to the lockfile location ('' when the lockfile is local).
  readonly projectRelativePath: string;
  // Path to the lockfile relative to context.projectRoot, e.g. '../package-lock.json' when
  // isInMonorepoRoot is true. Use this (not fileName) when reporting an AuditIssue.filePath,
  // so it resolves correctly against projectRoot regardless of where the lockfile lives.
  readonly filePathFromProjectRoot: string;
}

export const lockfileCandidates: ReadonlyArray<{
  readonly fileName: string;
  readonly type: LockfileType;
}> = [
  { fileName: 'package-lock.json', type: 'npm' },
  { fileName: 'npm-shrinkwrap.json', type: 'npm' },
  { fileName: 'yarn.lock', type: 'yarn' },
  { fileName: 'pnpm-lock.yaml', type: 'pnpm' },
];

export function isDependencyFilePath(filePath: string): boolean {
  return (
    filePath.endsWith('package.json') ||
    lockfileCandidates.some((candidate) => filePath.endsWith(candidate.fileName))
  );
}

/**
 * Checks whether the current PR touches package.json or a lockfile. getChangedFiles()
 * is scoped to the project root, so in a monorepo workspace a change to the
 * monorepo-root lockfile (which findLockfile falls back to) is filtered out of it;
 * for that case the full PR diff headers are scanned as well.
 */
export async function hasPullRequestDependencyChanges(context: AuditContext): Promise<boolean> {
  const changedFiles = await context.getChangedFiles();
  if (changedFiles.some((file) => isDependencyFilePath(file))) {
    return true;
  }
  if (context.monorepoRoot === undefined || context.monorepoRoot === context.projectRoot) {
    return false;
  }
  const fullDiff = await context.getDiff();
  return [...fullDiff.matchAll(/^\+\+\+ b\/(.+)$/gm)].some(
    (match) => match[1] !== undefined && isDependencyFilePath(match[1]),
  );
}

export async function findLockfile(context: AuditContext): Promise<LockfileInfo | undefined> {
  for (const candidate of lockfileCandidates) {
    if (await context.fileExists(candidate.fileName)) {
      return {
        type: candidate.type,
        fileName: candidate.fileName,
        content: await context.readFile(candidate.fileName),
        isInMonorepoRoot: false,
        projectRelativePath: '',
        filePathFromProjectRoot: candidate.fileName,
      };
    }
  }

  if (context.monorepoRoot !== undefined && context.monorepoRoot !== context.projectRoot) {
    for (const candidate of lockfileCandidates) {
      const monorepoLockfilePath = path.join(context.monorepoRoot, candidate.fileName);
      try {
        const content = await fs.readFile(monorepoLockfilePath, 'utf8');
        return {
          type: candidate.type,
          fileName: candidate.fileName,
          content,
          isInMonorepoRoot: true,
          projectRelativePath: path
            .relative(context.monorepoRoot, context.projectRoot)
            .split(path.sep)
            .join('/'),
          filePathFromProjectRoot: path
            .relative(context.projectRoot, monorepoLockfilePath)
            .split(path.sep)
            .join('/'),
        };
      } catch (error) {
        // Not present in the monorepo root either; try the next candidate. Other
        // errors (permissions, IO) are real failures and should surface.
        if (!isMissingFileError(error)) {
          throw error;
        }
      }
    }
  }

  return undefined;
}
