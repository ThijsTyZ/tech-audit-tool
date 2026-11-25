import chalk from 'chalk';

import { type CliOptions } from './options';
import { type GenericPullRequestInfo } from '../utils/repoCloner';

/** What a platform calls a pull request in messages. */
export type PullRequestNoun = 'MR' | 'PR';

/** Branches and metadata of a pull request, as resolved for a local checkout. */
export interface PullRequestBranches {
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly title?: string;
  readonly description?: string;
}

/** A credential the review can store in the CLI options, so posting comments can reuse it. */
export interface PullRequestCredential {
  readonly storeIn: (options: CliOptions) => void;
}

/** Access to one pull request through the platform API with a resolved credential. */
export interface PullRequestRemoteAccess extends PullRequestCredential {
  /** Git `http.extraHeader` value that authenticates the clone. */
  readonly authHeader: string;
  readonly fetchPullRequest: () => Promise<GenericPullRequestInfo>;
}

/** One pull request on a platform, parsed from its URL. */
export interface PullRequestReference {
  readonly number: number;
  /** The repository as named in messages, e.g. `owner/repo`. */
  readonly repositoryLabel: string;
  /** Error shown when there is no local checkout and no credential to clone with. */
  readonly missingCloneCredentialsMessage: string;
  readonly findLocalCheckout: () => string | undefined;
  /**
   * Resolves the branches of the pull request for a local checkout, through the platform API
   * and/or CLI; may store the resolved credential in `options`.
   */
  readonly resolveLocalBranches: (
    localPath: string,
    options: CliOptions,
  ) => Promise<PullRequestBranches | undefined>;
  readonly resolveRemoteAccess: (options: CliOptions) => PullRequestRemoteAccess | undefined;
}

/** A pull request selected by `--pr-url`, `--repo` and `--pr-number` instead of a positional URL. */
export interface FlagSelectedPullRequest {
  readonly number: number;
  readonly repositoryLabel: string;
  readonly access: PullRequestRemoteAccess;
}

/** A code-hosting platform the PR review can read pull requests from and post comments to. */
export interface PullRequestPlatform {
  /** Prefix of the platform's inline report formats, e.g. `github` in `github-inline-all`. */
  readonly id: string;
  readonly displayName: string;
  readonly noun: PullRequestNoun;
  /** The API and/or CLI tried to resolve a local pull request's branches, e.g. `gh CLI`. */
  readonly branchSources: string;
  /** Warning shown when the user picks an inline report format without a credential. */
  readonly missingPostingCredentialsWarning: string;
  /** Whether `url` is a pull request URL of this platform. */
  readonly matchesPullRequestUrl: (url: string) => boolean;
  /** Looser check of a `--pr-url` value, used to pick the platform comments are posted to. */
  readonly isPlatformUrl: (url: string) => boolean;
  readonly parsePullRequestUrl: (url: string) => PullRequestReference;
  readonly resolveCredential: (options: CliOptions) => PullRequestCredential | undefined;
}

/** The fallback platform, which also serves remote reviews selected by flags. */
export interface FallbackPullRequestPlatform extends PullRequestPlatform {
  /** Resolves the pull request named by `--pr-url`, `--repo` and `--pr-number`; exits on errors. */
  readonly resolveFlagSelectedPullRequest: (options: CliOptions) => FlagSelectedPullRequest;
}

export interface PullRequestPlatformRegistry {
  /** Platforms checked in order before the fallback. */
  readonly platforms: ReadonlyArray<PullRequestPlatform>;
  /** Used when no other platform matches the URL or credentials. */
  readonly fallback: FallbackPullRequestPlatform;
}

/** Prints `message` as an error and exits the CLI with code 1. */
export function exitWithError(message: string): never {
  console.error(chalk.red(message));
  // eslint-disable-next-line unicorn/no-process-exit -- the PR review CLI stops on unusable input
  process.exit(1);
}

/** Keeps the branch fields of a platform's pull request info, dropping an empty title or body. */
export function toPullRequestBranches(info: PullRequestBranches): PullRequestBranches {
  return {
    baseBranch: info.baseBranch,
    headBranch: info.headBranch,
    ...(info.title ? { title: info.title } : {}),
    ...(info.description ? { description: info.description } : {}),
  };
}

/** Runs an API lookup of a pull request's branches, treating a failure as "not resolved". */
export async function fetchBranchesOrUndefined(
  fetchInfo: () => Promise<PullRequestBranches>,
): Promise<PullRequestBranches | undefined> {
  try {
    return toPullRequestBranches(await fetchInfo());
  } catch {
    return undefined;
  }
}
