import chalk from 'chalk';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

import { selectProjectDirectory } from './monorepo';
import { type CliOptions } from './options';
import {
  type PullRequestBranches,
  type PullRequestNoun,
  type PullRequestPlatform,
  type PullRequestPlatformRegistry,
  type PullRequestRemoteAccess,
  exitWithError,
} from './pullRequestPlatform';
import { pullRequestPlatformRegistry } from './pullRequestPlatforms';
import { selectBaseBranch } from './pullRequestPrompts';
import { saveLastBaseBranch } from '../utils/projectHistory';
import { cloneForPullRequestReview } from '../utils/repoCloner';

/** Where the PR review runs: a local checkout, or a temporary clone to clean up afterwards. */
export interface PullRequestSource {
  readonly rootDirectory: string;
  readonly isRemoteReview: boolean;
  readonly cleanup?: () => Promise<void>;
}

interface PlatformUrl {
  readonly platform: PullRequestPlatform;
  readonly url: string;
}

/**
 * The platform whose pull request URL was passed. A positional URL is checked for every platform;
 * `--pr-url` only for the non-fallback ones, since the fallback serves it as a remote review.
 */
export function findPlatformUrl(
  directoryOrUrl: string | undefined,
  options: CliOptions,
  registry: PullRequestPlatformRegistry,
): PlatformUrl | undefined {
  for (const platform of registry.platforms) {
    const url = [directoryOrUrl, options.pullRequestUrl].find(
      (candidate) => candidate !== undefined && platform.matchesPullRequestUrl(candidate),
    );
    if (url !== undefined) return { platform, url };
  }
  const { fallback } = registry;
  return directoryOrUrl !== undefined && fallback.matchesPullRequestUrl(directoryOrUrl)
    ? { platform: fallback, url: directoryOrUrl }
    : undefined;
}

/** Asks for the base branch unless one was passed; non-interactive runs fail with `error` instead. */
async function ensureBaseBranch(
  rootDirectory: string,
  options: CliOptions,
  error: string,
): Promise<void> {
  if (!options.pullRequestBase) {
    if (options.nonInteractive === true) exitWithError(error);
    options.pullRequestBase = await selectBaseBranch(rootDirectory);
  }
  saveLastBaseBranch(rootDirectory, options.pullRequestBase);
}

function useResolvedBranches(
  noun: PullRequestNoun,
  number: number,
  branches: PullRequestBranches,
  localPath: string,
  options: CliOptions,
): void {
  console.log(chalk.blue(`Branches: ${branches.headBranch} → ${branches.baseBranch}`));
  if (branches.title !== undefined) {
    console.log(chalk.blue(`${noun}: ${branches.title}`));
    options.pullRequestTitle = branches.title;
  }
  if (branches.description !== undefined) {
    options.pullRequestDescription = branches.description;
  }

  // Fetch remote refs so we have up-to-date origin/<branch>. Branch names come from the platform
  // (the head branch is chosen by the PR author), so pass them as arguments without a shell and
  // after `--`, so they can be neither shell syntax nor git options.
  try {
    execFileSync('git', ['fetch', 'origin', '--', branches.headBranch, branches.baseBranch], {
      cwd: localPath,
      encoding: 'utf8',
      stdio: 'pipe',
    });
  } catch {
    console.log(chalk.yellow('Warning: git fetch failed, using existing local refs'));
  }

  options.pullRequestBase = `origin/${branches.baseBranch}`;
  options.pullRequestHead = `origin/${branches.headBranch}`;
  options.pullRequestNumber = String(number);
  console.log(chalk.green(`Using local checkout for ${noun} review`));
}

async function useInteractiveBranches(
  platform: PullRequestPlatform,
  number: number,
  localPath: string,
  options: CliOptions,
): Promise<void> {
  const { noun, branchSources } = platform;
  console.log(
    chalk.yellow(
      `Could not fetch ${noun} branch info via ${branchSources}, using interactive selection`,
    ),
  );
  await ensureBaseBranch(
    localPath,
    options,
    `Error: could not determine ${noun} branches via ${branchSources}; ` +
      '--non-interactive requires --pr-base in this case.',
  );
  options.pullRequestHead ??= 'HEAD';
  options.pullRequestNumber = String(number);
}

/** Fetches the pull request, clones it and points the options at the clone. */
async function cloneRemotePullRequest(
  noun: PullRequestNoun,
  number: number,
  access: PullRequestRemoteAccess,
  options: CliOptions,
  beforeCloneMessage?: string,
): Promise<PullRequestSource> {
  const info = await access.fetchPullRequest();
  console.log(chalk.blue(`${noun}: ${info.title}`));
  console.log(chalk.blue(`Branches: ${info.headBranch} → ${info.baseBranch}`));
  if (info.isFromFork) {
    console.log(chalk.yellow(`Note: This ${noun} is from a fork`));
  }
  if (beforeCloneMessage !== undefined) console.log(chalk.blue(beforeCloneMessage));

  const cloneResult = await cloneForPullRequestReview(info, access.authHeader, {
    shouldInstallDeps: options.installDeps,
    shouldAllowInstallScripts: options.allowInstallScripts,
  });

  options.isForkPullRequest = info.isFromFork;
  options.pullRequestBase = cloneResult.baseBranchRef;
  options.pullRequestHead = 'HEAD';
  access.storeIn(options);
  options.pullRequestNumber = String(number);
  options.pullRequestTitle = info.title;
  if (info.description !== undefined) {
    options.pullRequestDescription = info.description;
  }

  console.log(chalk.green('Repository cloned successfully'));
  return {
    rootDirectory: cloneResult.cloneDirectory,
    isRemoteReview: true,
    cleanup: cloneResult.cleanup,
  };
}

/** Local-first review of a pull request URL: use a known checkout, otherwise clone. */
async function resolveFromUrl(
  { platform, url }: PlatformUrl,
  options: CliOptions,
): Promise<PullRequestSource> {
  const reference = platform.parsePullRequestUrl(url);
  const { noun } = platform;
  console.log(chalk.blue(`${noun} #${String(reference.number)} from ${reference.repositoryLabel}`));

  const localPath = reference.findLocalCheckout();
  if (localPath === undefined) {
    const access = reference.resolveRemoteAccess(options);
    if (access === undefined) exitWithError(reference.missingCloneCredentialsMessage);
    console.log(chalk.blue(`No local checkout found. Cloning ${reference.repositoryLabel}...`));
    return cloneRemotePullRequest(noun, reference.number, access, options);
  }

  console.log(chalk.blue(`Found local checkout: ${localPath}`));
  const branches = await reference.resolveLocalBranches(localPath, options);
  if (branches === undefined) {
    await useInteractiveBranches(platform, reference.number, localPath, options);
  } else {
    useResolvedBranches(noun, reference.number, branches, localPath, options);
  }
  return { rootDirectory: localPath, isRemoteReview: false };
}

async function resolveLocalDirectory(
  directoryOrUrl: string | undefined,
  options: CliOptions,
): Promise<PullRequestSource> {
  let rootDirectory: string;
  if (directoryOrUrl) {
    rootDirectory = path.resolve(process.cwd(), directoryOrUrl);
  } else if (options.nonInteractive === true) {
    rootDirectory = process.cwd();
  } else {
    rootDirectory = await selectProjectDirectory();
  }
  console.log(chalk.blue(`Project: ${rootDirectory}`));

  await ensureBaseBranch(
    rootDirectory,
    options,
    'Error: --non-interactive requires --pr-base (or --pr-url) to be set.',
  );
  console.log(chalk.blue(`Base branch: ${String(options.pullRequestBase)}`));

  options.pullRequestHead ??= 'HEAD';
  console.log(chalk.blue(`Head: ${options.pullRequestHead}`));
  return { rootDirectory, isRemoteReview: false };
}

/**
 * Decides what the PR review audits and fills the PR fields of `options` (base, head, number,
 * title, credentials):
 * 1. a pull request URL of a registered platform: its local checkout, else a clone;
 * 2. `--pr-url`, `--repo` or `--pr-number` otherwise: a clone through the fallback platform;
 * 3. else a local directory, with the base branch from `--pr-base` or a prompt.
 */
export async function resolvePullRequestSource(
  directoryOrUrl: string | undefined,
  options: CliOptions,
  registry: PullRequestPlatformRegistry = pullRequestPlatformRegistry,
): Promise<PullRequestSource> {
  const platformUrl = findPlatformUrl(directoryOrUrl, options, registry);
  if (platformUrl !== undefined) return resolveFromUrl(platformUrl, options);

  const isFlagRemoteMode = Boolean(
    options.pullRequestUrl ||
    (options.repo && options.pullRequestNumber) ||
    (options.pullRequestNumber && !directoryOrUrl),
  );
  if (isFlagRemoteMode) {
    const { fallback } = registry;
    const selected = fallback.resolveFlagSelectedPullRequest(options);
    console.log(
      chalk.blue(
        `Fetching ${fallback.noun} #${String(selected.number)} from ${selected.repositoryLabel}...`,
      ),
    );
    return cloneRemotePullRequest(
      fallback.noun,
      selected.number,
      selected.access,
      options,
      'Cloning repository...',
    );
  }

  return resolveLocalDirectory(directoryOrUrl, options);
}
