import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { type PullRequestInfo } from './githubApi';

export interface CloneResult {
  readonly cloneDirectory: string;
  readonly baseBranchRef: string;
  readonly cleanup: () => Promise<void>;
}

interface CloneOptions {
  readonly shouldInstallDeps?: boolean | undefined;
}

const execFileAsync = promisify(execFile);

async function execGit(gitArguments: ReadonlyArray<string>, cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', [...gitArguments], { cwd, timeout: 120_000 });
  return stdout;
}

async function execInstallCommand(
  command: string,
  commandArguments: ReadonlyArray<string>,
  cwd: string,
): Promise<string> {
  const { stdout } = await execFileAsync(command, [...commandArguments], {
    cwd,
    timeout: 300_000,
  });
  return stdout;
}

function buildAuthenticatedUrl(cloneUrl: string, token: string): string {
  const url = new URL(cloneUrl);
  url.username = 'x-access-token';
  url.password = token;
  return url.toString();
}

async function detectPackageManager(directory: string): Promise<'pnpm' | 'yarn' | 'npm'> {
  try {
    await fs.access(path.join(directory, 'pnpm-lock.yaml'));
    return 'pnpm';
  } catch {
    // not pnpm
  }
  try {
    await fs.access(path.join(directory, 'yarn.lock'));
    return 'yarn';
  } catch {
    // not yarn
  }
  return 'npm';
}

export async function cloneForPullRequestReview(
  prInfo: PullRequestInfo,
  token: string,
  options?: CloneOptions,
): Promise<CloneResult> {
  const temporaryDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tech-audit-'));

  const cleanup = async (): Promise<void> => {
    try {
      await fs.rm(temporaryDirectory, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup
    }
  };

  try {
    const authenticatedBaseUrl = buildAuthenticatedUrl(prInfo.cloneUrl, token);

    if (prInfo.isFromFork && prInfo.forkCloneUrl) {
      // For fork PRs: clone the base repo, then fetch the head branch from the fork
      const authenticatedForkUrl = buildAuthenticatedUrl(prInfo.forkCloneUrl, token);

      await execGit(
        [
          'clone',
          '--depth=1',
          '--single-branch',
          '--branch',
          prInfo.baseBranch,
          authenticatedBaseUrl,
          temporaryDirectory,
        ],
        os.tmpdir(),
      );

      await execGit(['remote', 'add', 'fork', authenticatedForkUrl], temporaryDirectory);
      await execGit(['fetch', '--depth=50', 'fork', prInfo.headBranch], temporaryDirectory);
      await execGit(
        ['checkout', '-b', prInfo.headBranch, `fork/${prInfo.headBranch}`],
        temporaryDirectory,
      );
      await execGit(['fetch', '--depth=50', 'origin', prInfo.baseBranch], temporaryDirectory);
    } else {
      // Regular PR: clone head branch, then fetch base
      await execGit(
        [
          'clone',
          '--depth=1',
          '--single-branch',
          '--branch',
          prInfo.headBranch,
          authenticatedBaseUrl,
          temporaryDirectory,
        ],
        os.tmpdir(),
      );

      await execGit(['fetch', '--depth=50', 'origin', prInfo.baseBranch], temporaryDirectory);
    }

    if (options?.shouldInstallDeps) {
      const packageManager = await detectPackageManager(temporaryDirectory);
      console.warn(`Installing dependencies with ${packageManager}...`);

      switch (packageManager) {
        case 'pnpm': {
          await execInstallCommand('pnpm', ['install', '--frozen-lockfile'], temporaryDirectory);
          break;
        }
        case 'yarn': {
          await execInstallCommand('yarn', ['install', '--frozen-lockfile'], temporaryDirectory);
          break;
        }
        case 'npm': {
          await execInstallCommand('npm', ['ci'], temporaryDirectory);
          break;
        }
        default: {
          break;
        }
      }
    }

    return {
      cloneDirectory: temporaryDirectory,
      baseBranchRef: `origin/${prInfo.baseBranch}`,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
