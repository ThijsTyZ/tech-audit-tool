import chalk from 'chalk';

import { type CliOptions, type ProjectInfo } from '../cli/options';

/**
 * Ingests false-positive marks left on PR comments — either a reply matching
 * the `/tech-audit false-positive: <reason>` convention or a 👎 reaction (see
 * `collectFalsePositiveMarks`, which fetches the PR's comments once and
 * resolves reply-vs-reaction precedence) — and records them to the
 * false-positives file, so the issue is suppressed starting with this run.
 * Best-effort: silently does nothing without a resolvable token/owner/repo,
 * since this is a convenience on top of the primary config-file suppression
 * mechanism.
 */
export async function ingestFalsePositiveMarksFromPr(
  project: ProjectInfo,
  options: CliOptions,
  falsePositivesPath: string | undefined,
): Promise<void> {
  if (options.pullRequestNumber === undefined) return;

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
        options.pullRequestNumber,
        azureToken,
      );

      if (marks.length > 0) {
        const { addFalsePositive } = await import('../core/FalsePositives');
        for (const mark of marks) {
          await addFalsePositive(
            project.path,
            {
              fingerprint: mark.fingerprint,
              reason: mark.reason,
              markedBy: mark.markedBy,
              markedAt: new Date().toISOString(),
            },
            falsePositivesPath,
          );
        }
        console.log(
          chalk.gray(
            `Recorded ${marks.length.toString()} new false-positive mark(s) from Azure DevOps PR threads.`,
          ),
        );
        return;
      }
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
      const { collectFalsePositiveMarks: collectGitlabFalsePositiveMarks } =
        await import('../reporters/GitlabMrReporter');
      const marks = await collectGitlabFalsePositiveMarks(
        gitlabRepoContext.host,
        gitlabRepoContext.projectPath,
        options.pullRequestNumber,
        gitlabToken,
      );

      if (marks.length > 0) {
        const { addFalsePositive } = await import('../core/FalsePositives');
        for (const mark of marks) {
          await addFalsePositive(
            project.path,
            {
              fingerprint: mark.fingerprint,
              reason: mark.reason,
              markedBy: mark.markedBy,
              markedAt: new Date().toISOString(),
            },
            falsePositivesPath,
          );
        }
        console.log(
          chalk.gray(
            `Recorded ${marks.length.toString()} new false-positive mark(s) from GitLab MR discussions.`,
          ),
        );
        return;
      }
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
      const { collectFalsePositiveMarks: collectBitbucketFalsePositiveMarks } =
        await import('../reporters/BitbucketPrReporter');
      const marks = await collectBitbucketFalsePositiveMarks(
        bitbucketRepoContext.workspace,
        bitbucketRepoContext.repoSlug,
        options.pullRequestNumber,
        bitbucketToken,
      );

      if (marks.length > 0) {
        const { addFalsePositive } = await import('../core/FalsePositives');
        for (const mark of marks) {
          await addFalsePositive(
            project.path,
            {
              fingerprint: mark.fingerprint,
              reason: mark.reason,
              markedBy: mark.markedBy,
              markedAt: new Date().toISOString(),
            },
            falsePositivesPath,
          );
        }
        console.log(
          chalk.gray(
            `Recorded ${marks.length.toString()} new false-positive mark(s) from Bitbucket PR comments.`,
          ),
        );
        return;
      }
    }
  }

  const { resolveGithubToken, detectRepoFromGitRemote } = await import('../utils/githubApi');
  const token = resolveGithubToken(options.githubToken);
  if (!token) return;

  let owner: string;
  let repo: string;
  try {
    ({ owner, repo } = detectRepoFromGitRemote(project.path));
  } catch {
    return;
  }

  const { collectFalsePositiveMarks } = await import('../reporters/GithubPrReporter');
  const marks = await collectFalsePositiveMarks(owner, repo, options.pullRequestNumber, token);
  if (marks.length === 0) return;

  const { addFalsePositive } = await import('../core/FalsePositives');
  for (const mark of marks) {
    await addFalsePositive(
      project.path,
      {
        fingerprint: mark.fingerprint,
        reason: mark.reason,
        markedBy: mark.markedBy,
        markedAt: new Date().toISOString(),
      },
      falsePositivesPath,
    );
  }
  console.log(
    chalk.gray(`Recorded ${marks.length.toString()} new false-positive mark(s) from PR comments.`),
  );
}
