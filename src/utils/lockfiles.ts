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

export async function findLockfile(context: AuditContext): Promise<LockfileInfo | undefined> {
  for (const candidate of lockfileCandidates) {
    if (await context.fileExists(candidate.fileName)) {
      return {
        type: candidate.type,
        fileName: candidate.fileName,
        content: await context.readFile(candidate.fileName),
        isInMonorepoRoot: false,
        projectRelativePath: '',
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
