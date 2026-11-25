import chalk from 'chalk';

import { type CliOptions } from './options';
import {
  type PullRequestCredential,
  type PullRequestPlatform,
  type PullRequestPlatformRegistry,
} from './pullRequestPlatform';
import { pullRequestPlatformRegistry } from './pullRequestPlatforms';

/** Which platform the review's comments go to, and whether they can be posted. */
export interface PullRequestPosting {
  /** The platform the pull request lives on, as far as the URL and credentials tell. */
  readonly platform: PullRequestPlatform;
  /** The platform comments will be posted to; undefined without a PR number or credential. */
  readonly postingPlatform: PullRequestPlatform | undefined;
  readonly pullRequestNumber: string | undefined;
  readonly credentials: ReadonlyMap<PullRequestPlatform, PullRequestCredential | undefined>;
}

function resolvePullRequestNumber(options: CliOptions): string | undefined {
  return (
    options.pullRequestNumber ??
    process.env['PR_NUMBER'] ??
    process.env['SYSTEM_PULLREQUEST_PULLREQUESTID'] ??
    process.env['SYSTEM_PULLREQUEST_PULLREQUESTNUMBER']
  );
}

/**
 * Picks the platform to post comments to and stores its credential and the PR number in
 * `options`. A non-fallback platform is chosen when the URL is one of its pull requests, or when
 * only it has a credential; otherwise the fallback is.
 */
export function configurePullRequestPosting(
  directoryOrUrl: string | undefined,
  options: CliOptions,
  registry: PullRequestPlatformRegistry = pullRequestPlatformRegistry,
): PullRequestPosting {
  const { fallback } = registry;
  const credentials = new Map(
    [...registry.platforms, fallback].map((platform) => [
      platform,
      platform.resolveCredential(options),
    ]),
  );
  const hasFallbackCredential = credentials.get(fallback) !== undefined;
  const platform =
    registry.platforms.find(
      (candidate) =>
        (directoryOrUrl !== undefined && candidate.matchesPullRequestUrl(directoryOrUrl)) ||
        (options.pullRequestUrl !== undefined && candidate.isPlatformUrl(options.pullRequestUrl)) ||
        (credentials.get(candidate) !== undefined && !hasFallbackCredential),
    ) ?? fallback;

  const pullRequestNumber = resolvePullRequestNumber(options);
  const postingPlatform = pullRequestNumber
    ? [platform, fallback].find((candidate) => credentials.get(candidate) !== undefined)
    : undefined;

  if (postingPlatform !== undefined && pullRequestNumber) {
    credentials.get(postingPlatform)?.storeIn(options);
    options.pullRequestNumber = pullRequestNumber;
    console.log(
      chalk.blue(
        `${postingPlatform.displayName} ${postingPlatform.noun} #${pullRequestNumber} — will post comments after audit`,
      ),
    );
  }

  return { platform, postingPlatform, pullRequestNumber, credentials };
}

/** Picks the report format: the posting platform's inline format in CI, else a prompt. */
export async function selectPullRequestReportFormat(
  posting: PullRequestPosting,
  options: CliOptions,
): Promise<void> {
  if (options.report) return;

  if (options.nonInteractive === true) {
    options.report =
      posting.postingPlatform === undefined
        ? 'markdown'
        : `${posting.postingPlatform.id}-inline-all`;
    console.log(chalk.blue(`Report format (non-interactive): ${options.report}`));
    return;
  }

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const choices: Array<{ name: string; value: string }> = [
    { name: 'Markdown', value: 'markdown' },
    { name: 'HTML', value: 'html' },
    { name: 'AI Prompt', value: 'prompt' },
  ];
  if (posting.pullRequestNumber) {
    const { id, noun } = posting.platform;
    choices.push(
      { name: `Create ${noun} comment for all issues`, value: `${id}-inline-all` },
      { name: `Create ${noun} comment for selected issues`, value: `${id}-inline-select` },
    );
  }

  const { format } = (await inquirer.prompt([
    {
      type: 'list',
      name: 'format',
      message: 'Select report format:',
      choices,
      default: 'markdown',
    },
  ])) as { format: string };
  options.report = format;

  for (const [platform, credential] of posting.credentials) {
    const isInlineFormat =
      format === `${platform.id}-inline-all` || format === `${platform.id}-inline-select`;
    if (isInlineFormat && credential === undefined) {
      console.log(chalk.yellow(platform.missingPostingCredentialsWarning));
    }
  }
}
