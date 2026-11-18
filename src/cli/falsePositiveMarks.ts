import chalk from 'chalk';

import { type CliOptions, type ProjectInfo } from '../cli/options';
import { type FalsePositiveEntry } from '../core/FalsePositives';

/** A false-positive mark left on the PR, before it is recorded. */
interface PullRequestMark {
  readonly fingerprint: string;
  readonly reason: string;
  readonly markedBy: string;
}

/** The marks found on the PR, and where they were found (for the log line). */
interface CollectedMarks {
  readonly marks: ReadonlyArray<PullRequestMark>;
  readonly source: string;
}

/**
 * Fetches the marks from the first platform that has a token, a matching remote and at least
 * one mark: Azure DevOps, GitLab, Bitbucket, then GitHub.
 */
async function collectPullRequestMarks(
  project: ProjectInfo,
  options: CliOptions,
  pullRequestNumber: string,
): Promise<CollectedMarks | undefined> {
  const { resolveAzureDevOpsToken, detectAzureRepoFromGitRemote } =
    await import('../utils/azureDevopsApi');
  const azureToken = resolveAzureDevOpsToken(options.azureToken);
  if (azureToken) {
    let repoContext;
    try {
      repoContext = detectAzureRepoFromGitRemote(project.path);
    } catch {
      repoContext = undefined;
    }
    if (repoContext) {
      const { collectFalsePositiveMarks } = await import('../reporters/AzureDevOpsPrReporter');
      const marks = await collectFalsePositiveMarks(
        repoContext.organizationUrl,
        repoContext.project,
        repoContext.repo,
        pullRequestNumber,
        azureToken,
      );
      if (marks.length > 0) return { marks, source: 'Azure DevOps PR threads' };
    }
  }

  const { resolveGitlabToken, detectGitlabRepoFromGitRemote } = await import('../utils/gitlabApi');
  const gitlabToken = resolveGitlabToken(options.gitlabToken);
  if (gitlabToken) {
    let gitlabRepoContext;
    try {
      gitlabRepoContext = detectGitlabRepoFromGitRemote(project.path);
    } catch {
      gitlabRepoContext = undefined;
    }
    if (gitlabRepoContext) {
      const { collectFalsePositiveMarks } = await import('../reporters/GitlabMrReporter');
      const marks = await collectFalsePositiveMarks(
        gitlabRepoContext.host,
        gitlabRepoContext.projectPath,
        pullRequestNumber,
        gitlabToken,
      );
      if (marks.length > 0) return { marks, source: 'GitLab MR discussions' };
    }
  }

  const { resolveBitbucketToken, detectBitbucketRepoFromGitRemote } =
    await import('../utils/bitbucketApi');
  const bitbucketToken = resolveBitbucketToken(options.bitbucketToken);
  if (bitbucketToken) {
    let bitbucketRepoContext;
    try {
      bitbucketRepoContext = detectBitbucketRepoFromGitRemote(project.path);
    } catch {
      bitbucketRepoContext = undefined;
    }
    if (bitbucketRepoContext) {
      const { collectFalsePositiveMarks } = await import('../reporters/BitbucketPrReporter');
      const marks = await collectFalsePositiveMarks(
        bitbucketRepoContext.workspace,
        bitbucketRepoContext.repoSlug,
        pullRequestNumber,
        bitbucketToken,
      );
      if (marks.length > 0) return { marks, source: 'Bitbucket PR comments' };
    }
  }

  const { resolveGithubToken, detectRepoFromGitRemote } = await import('../utils/githubApi');
  const token = resolveGithubToken(options.githubToken);
  if (!token) return undefined;

  let owner: string;
  let repo: string;
  try {
    ({ owner, repo } = detectRepoFromGitRemote(project.path));
  } catch {
    return undefined;
  }

  const { collectFalsePositiveMarks } = await import('../reporters/GithubPrReporter');
  const marks = await collectFalsePositiveMarks(owner, repo, pullRequestNumber, token);
  return marks.length > 0 ? { marks, source: 'PR comments' } : undefined;
}

/**
 * Ingests false-positive marks left on PR comments — either a reply matching
 * the `/tech-audit false-positive: <reason>` convention or a 👎 reaction (see
 * `collectFalsePositiveMarks`, which fetches the PR's comments once and
 * resolves reply-vs-reaction precedence) — and records them to the
 * false-positives file, so the issue is suppressed starting with this run. Returns the
 * recorded entries: a PR gated by its base configuration does not read the file it wrote.
 * Best-effort: silently does nothing without a resolvable token/owner/repo,
 * since this is a convenience on top of the primary config-file suppression
 * mechanism.
 */
export async function ingestFalsePositiveMarksFromPr(
  project: ProjectInfo,
  options: CliOptions,
  falsePositivesPath: string | undefined,
): Promise<ReadonlyArray<FalsePositiveEntry>> {
  if (options.pullRequestNumber === undefined) return [];

  const collected = await collectPullRequestMarks(project, options, options.pullRequestNumber);
  if (collected === undefined) return [];

  const { addFalsePositive } = await import('../core/FalsePositives');
  const markedAt = new Date().toISOString();
  const entries = collected.marks.map(
    (mark): FalsePositiveEntry => ({
      fingerprint: mark.fingerprint,
      reason: mark.reason,
      markedBy: mark.markedBy,
      markedAt,
    }),
  );
  for (const entry of entries) {
    await addFalsePositive(project.path, entry, falsePositivesPath);
  }
  console.log(
    chalk.gray(
      `Recorded ${entries.length.toString()} new false-positive mark(s) from ${collected.source}.`,
    ),
  );
  return entries;
}
