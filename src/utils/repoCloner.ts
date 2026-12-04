import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

import { createProjectCommandEnvironment } from './projectCommandEnvironment';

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

export interface InstallOptions {
  /**
   * Runs the dependencies' lifecycle scripts (`postinstall` and the like). Off by default: in a
   * PR review they are code from the PR, and a fork PR's scripts would run on the reviewer's
   * machine.
   */
  readonly shouldAllowInstallScripts?: boolean | undefined;
}

interface CloneOptions extends InstallOptions {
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

const redactedCredentials = '[REDACTED]';

/** Removes the token and the Authorization header value built from it from `text`. */
function redactCredentials(text: string, token: string): string {
  const secrets = [resolveGitAuthHeader(token), token.trim()].filter((secret) => secret.length > 0);
  let redacted = text;
  for (const secret of secrets) {
    redacted = redacted.replaceAll(secret, redactedCredentials);
  }
  return redacted;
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
  try {
    const { stdout } = await execFileAsync('git', [...authArguments, ...gitArguments], {
      cwd,
      timeout: 120_000,
    });
    return stdout;
  } catch (error) {
    if (token === undefined) throw error;
    // Node puts the full command line, including the Authorization header, in the message
    // of a failed command. Rethrow without it so the credentials never reach a log.
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(redactCredentials(message, token));
  }
}

/**
 * How far the history is deepened per attempt while looking for the merge-base. The clone
 * starts shallow because most PRs branch off close to the tip of their base; only when the
 * histories do not meet yet is more fetched, and as a last resort everything.
 */
const deepenSteps: ReadonlyArray<number> = [50, 200, 1000];

interface HistorySource {
  readonly remote: string;
  readonly branch: string;
}

/** Fetch refspec that also creates/updates the remote-tracking ref of a single branch. */
function trackingRefspec(source: HistorySource): string {
  return `+refs/heads/${source.branch}:refs/remotes/${source.remote}/${source.branch}`;
}

async function hasMergeBase(directory: string, baseRef: string): Promise<boolean> {
  try {
    const output = await execGit(['merge-base', baseRef, 'HEAD'], directory);
    return output.trim().length > 0;
  } catch {
    return false;
  }
}

/** The commits at which the shallow clone cuts off history; empty for a complete clone. */
async function readShallowBoundary(directory: string): Promise<ReadonlySet<string>> {
  try {
    const gitPath = await execGit(['rev-parse', '--git-path', 'shallow'], directory);
    const content = await fs.readFile(path.resolve(directory, gitPath.trim()), 'utf8');
    return new Set(content.split('\n').filter((line) => line.length > 0));
  } catch {
    // No shallow file: the history is complete.
    return new Set();
  }
}

/**
 * Whether the clone holds everything the review needs of the PR: a merge-base, and every
 * commit between the base and the head. A merge-base alone is not enough. When a long-lived
 * branch merged its base recently, the merge-base is only a few commits deep while older
 * commits of the PR are still cut off behind the shallow boundary.
 */
async function isPullRequestHistoryComplete(directory: string, baseRef: string): Promise<boolean> {
  if (!(await hasMergeBase(directory, baseRef))) return false;

  const shallowBoundary = await readShallowBoundary(directory);
  if (shallowBoundary.size === 0) return true;

  try {
    const output = await execGit(['rev-list', `${baseRef}..HEAD`], directory);
    return !output.split('\n').some((commit) => shallowBoundary.has(commit.trim()));
  } catch {
    return false;
  }
}

async function isShallowRepository(directory: string): Promise<boolean> {
  try {
    const output = await execGit(['rev-parse', '--is-shallow-repository'], directory);
    return output.trim() === 'true';
  } catch {
    return false;
  }
}

/**
 * Deepens the shallow clone until the base and the checked-out head share a commit and all
 * commits of the PR are present. Without the merge-base the review cannot tell the PR's own
 * changes from what landed on the base since it branched off, and without the full range
 * `git log base..head` cannot list all commits of the PR.
 * Best-effort: when no merge-base turns up, the review falls back to the tip of the base
 * and says so in the report.
 */
async function fetchHistoryUntilMergeBase(
  directory: string,
  baseRef: string,
  sources: ReadonlyArray<HistorySource>,
  token: string,
): Promise<void> {
  const fetchSources = async (depthArgument: string): Promise<void> => {
    for (const source of sources) {
      await execGit(
        ['fetch', depthArgument, source.remote, trackingRefspec(source)],
        directory,
        token,
      );
    }
  };

  try {
    for (const step of deepenSteps) {
      if (await isPullRequestHistoryComplete(directory, baseRef)) return;
      if (!(await isShallowRepository(directory))) return;
      await fetchSources(`--deepen=${step.toString()}`);
    }

    if (await isPullRequestHistoryComplete(directory, baseRef)) return;
    if (await isShallowRepository(directory)) {
      await fetchSources('--unshallow');
    }
  } catch (error) {
    // `execGit` already strips the credentials from the message of a failed command.
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`Could not fetch more history to find the merge-base of the PR: ${reason}`);
  }
}

async function execInstallCommand(
  command: string,
  commandArguments: ReadonlyArray<string>,
  cwd: string,
  environment: NodeJS.ProcessEnv,
): Promise<string> {
  const { stdout } = await execFileAsync(command, [...commandArguments], {
    cwd,
    timeout: 300_000,
    env: environment,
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

/**
 * The flags that keep a Yarn install from running scripts, for the Yarn that actually runs
 * (asked under the install environment, so a committed release is ignored) rather than what
 * the checkout's files suggest. Classic takes `--ignore-scripts`; Berry ignores
 * `enableScripts` for workspaces and `dependenciesMeta.built`, so it skips the whole build
 * step: `--mode=skip-build` from Yarn 3, `--skip-builds` in Yarn 2. Throws when the version cannot be established, so the install
 * does not run unprotected.
 */
async function yarnNoScriptArguments(
  directory: string,
  environment: NodeJS.ProcessEnv,
): Promise<ReadonlyArray<string>> {
  const version = await execInstallCommand('yarn', ['--version'], directory, environment).catch(
    () => '',
  );
  const majorVersion = Number.parseInt(version.trim().split('.', 1)[0] ?? '', 10);
  if (Number.isNaN(majorVersion)) {
    throw new TypeError(
      `Could not determine the Yarn version (got '${version.trim()}'), so the install cannot be run without lifecycle scripts. Pass --allow-install-scripts to install anyway.`,
    );
  }
  if (majorVersion >= 3) return ['--mode=skip-build'];
  // Yarn 2 named the same option `--skip-builds`; Yarn 3 renamed it to `--mode=skip-build`.
  return majorVersion === 2 ? ['--skip-builds'] : ['--ignore-scripts'];
}

/**
 * Installs the dependencies of a checkout with the package manager its lockfile belongs to.
 * The package manager gets the project-command environment (no AI keys or platform tokens),
 * and lifecycle scripts, pnpm hooks and a repository-pinned yarn release are disabled unless
 * `shouldAllowInstallScripts` is set.
 */
export async function installDependencies(
  directory: string,
  options: InstallOptions = {},
): Promise<void> {
  const packageManager = await detectPackageManager(directory);
  const isScriptAllowed = options.shouldAllowInstallScripts === true;
  console.warn(
    `Installing dependencies with ${packageManager}${isScriptAllowed ? ' (lifecycle scripts enabled)' : ' without lifecycle scripts'}...`,
  );
  const environment: NodeJS.ProcessEnv = {
    ...createProjectCommandEnvironment(),
    // YARN_IGNORE_PATH stops a release committed to the repository (`yarnPath`) from running;
    // YARN_ENABLE_SCRIPTS is a second line of defence next to the flags per Yarn version.
    ...(isScriptAllowed ? {} : { YARN_ENABLE_SCRIPTS: 'false', YARN_IGNORE_PATH: '1' }),
  };
  const noScriptArguments = isScriptAllowed ? [] : ['--ignore-scripts'];

  switch (packageManager) {
    case 'pnpm': {
      const pnpmfileArguments = isScriptAllowed ? [] : ['--ignore-pnpmfile'];
      await execInstallCommand(
        'pnpm',
        ['install', '--frozen-lockfile', ...noScriptArguments, ...pnpmfileArguments],
        directory,
        environment,
      );
      break;
    }
    case 'yarn': {
      const yarnArguments = isScriptAllowed
        ? []
        : await yarnNoScriptArguments(directory, environment);
      await execInstallCommand(
        'yarn',
        ['install', '--frozen-lockfile', ...yarnArguments],
        directory,
        environment,
      );
      break;
    }
    case 'npm': {
      const npmCommand = (await hasNpmLockfile(directory)) ? 'ci' : 'install';
      await execInstallCommand('npm', [npmCommand, ...noScriptArguments], directory, environment);
      break;
    }
    default: {
      break;
    }
  }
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

  const baseSource: HistorySource = { remote: 'origin', branch: prInfo.baseBranch };
  const baseBranchRef = `origin/${prInfo.baseBranch}`;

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
        ['fetch', '--depth=50', 'origin', trackingRefspec(baseSource)],
        temporaryDirectory,
        token,
      );
      await fetchHistoryUntilMergeBase(
        temporaryDirectory,
        baseBranchRef,
        [{ remote: 'fork', branch: prInfo.headBranch }, baseSource],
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

      // The clone is single-branch, so a plain `fetch origin <base>` would only update
      // FETCH_HEAD: the explicit refspec is what creates `origin/<base>`.
      await execGit(
        ['fetch', '--depth=50', 'origin', trackingRefspec(baseSource)],
        temporaryDirectory,
        token,
      );
      await fetchHistoryUntilMergeBase(
        temporaryDirectory,
        baseBranchRef,
        [{ remote: 'origin', branch: prInfo.headBranch }, baseSource],
        token,
      );
    }

    if (options?.shouldInstallDeps) {
      await installDependencies(temporaryDirectory, options);
    }

    return {
      cloneDirectory: temporaryDirectory,
      baseBranchRef,
      cleanup,
    };
  } catch (error) {
    await cleanup();
    throw error;
  }
}
