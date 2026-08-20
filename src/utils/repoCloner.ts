import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

export interface GenericPullRequestInfo {
  readonly number: number;
  readonly title: string;
  readonly description?: string;
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly headSha?: string;
  readonly cloneUrl: string;
  readonly isFromFork: boolean;
  readonly forkCloneUrl?: string;
}

export interface CloneResult {
  readonly cloneDirectory: string;
  readonly baseBranchRef: string;
  readonly cleanup: () => Promise<void>;
}

interface CloneOptions {
  readonly shouldInstallDeps?: boolean | undefined;
}

const execFileAsync = promisify(execFile);

function resolveGitAuthHeader(token: string): string {
  const trimmed = token.trim();
  if (
    trimmed.startsWith('Bearer ') ||
    trimmed.startsWith('bearer ') ||
    trimmed.startsWith('Basic ') ||
    trimmed.startsWith('basic ')
  ) {
    return trimmed;
  }
  return `Bearer ${trimmed}`;
}

async function execGit(
  gitArguments: ReadonlyArray<string>,
  cwd: string,
  token?: string,
): Promise<string> {
  const authArguments: Array<string> =
    token === undefined
      ? []
      : ['-c', `http.extraHeader=Authorization: ${resolveGitAuthHeader(token)}`];
  const { stdout } = await execFileAsync('git', [...authArguments, ...gitArguments], {
    cwd,
    timeout: 120_000,
  });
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

async function hasNpmLockfile(directory: string): Promise<boolean> {
  try {
    await fs.access(path.join(directory, 'package-lock.json'));
    return true;
  } catch {
    // not package-lock
  }

  try {
    await fs.access(path.join(directory, 'npm-shrinkwrap.json'));
    return true;
  } catch {
    // not npm-shrinkwrap
  }

  return false;
}

export async function cloneForPullRequestReview(
  prInfo: GenericPullRequestInfo,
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
    if (prInfo.isFromFork && !prInfo.forkCloneUrl) {
      throw new Error(
        'Pull request is from a fork but no fork clone URL is available. Cannot clone the head branch.',
      );
    }

    if (prInfo.isFromFork && prInfo.forkCloneUrl) {
      // For fork PRs: clone the base repo, then fetch the head branch from the fork
      await execGit(
        [
          'clone',
          '--depth=1',
          '--single-branch',
          '--branch',
          prInfo.baseBranch,
          prInfo.cloneUrl,
          temporaryDirectory,
        ],
        os.tmpdir(),
        token,
      );

      await execGit(['remote', 'add', 'fork', prInfo.forkCloneUrl], temporaryDirectory);
      await execGit(['fetch', '--depth=50', 'fork', prInfo.headBranch], temporaryDirectory, token);
      await execGit(
        ['checkout', '-b', prInfo.headBranch, `fork/${prInfo.headBranch}`],
        temporaryDirectory,
      );
      await execGit(
        ['fetch', '--depth=50', 'origin', prInfo.baseBranch],
        temporaryDirectory,
        token,
      );
    } else {
      // Regular PR: clone head branch, then fetch base
      await execGit(
        [
          'clone',
          '--depth=1',
          '--single-branch',
          '--branch',
          prInfo.headBranch,
          prInfo.cloneUrl,
          temporaryDirectory,
        ],
        os.tmpdir(),
        token,
      );

      await execGit(
        ['fetch', '--depth=50', 'origin', prInfo.baseBranch],
        temporaryDirectory,
        token,
      );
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
          const npmCommandArguments = (await hasNpmLockfile(temporaryDirectory))
            ? ['ci']
            : ['install'];
          await execInstallCommand('npm', npmCommandArguments, temporaryDirectory);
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
