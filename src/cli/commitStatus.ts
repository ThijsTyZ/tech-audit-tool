import chalk from 'chalk';

import { type BudgetOverrun, type GatedAspect, hasNoAuditResult } from '../cli/gating';
import { type CliOptions, type ProjectInfo } from '../cli/options';
import { type AuditResult } from '../types';

async function resolveLocalHeadCommitSha(projectPath: string): Promise<string | undefined> {
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const execFileAsync = promisify(execFile);
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: projectPath });
    return stdout.trim();
  } catch (error) {
    console.debug('Could not resolve HEAD commit SHA:', error);
    return undefined;
  }
}

/**
 * Resolves the commit SHA to attach a status to. When a PR number is known,
 * asks GitHub for the PR's actual head SHA — the local working tree's HEAD is
 * not a reliable stand-in in PR-review flows that fetch a ref without checking
 * it out (only `git rev-parse HEAD` in the audited directory), so it would
 * post the status to the wrong commit. Falls back to the local HEAD for
 * non-PR runs (e.g. the main audit CLI) where no PR context exists.
 */
async function resolveHeadCommitSha(
  projectPath: string,
  owner: string,
  repo: string,
  token: string,
  pullRequestNumber: string | undefined,
): Promise<string | undefined> {
  if (pullRequestNumber !== undefined) {
    try {
      const { fetchPullRequestInfo } = await import('../utils/githubApi');
      const prInfo = await fetchPullRequestInfo(owner, repo, Number(pullRequestNumber), token);
      return prInfo.headSha;
    } catch (error) {
      console.warn(
        chalk.yellow(
          'Warning: Could not fetch PR head SHA from GitHub, falling back to local HEAD.',
        ),
        error,
      );
    }
  }

  return resolveLocalHeadCommitSha(projectPath);
}

/** The state and description of the commit status for one audit result. */
export interface CommitStatusOutcome {
  readonly isFailed: boolean;
  readonly description: string;
}

/**
 * Decides the commit status. A run in which no aspect produced a result has no score: its
 * placeholder 0 is neither held against the threshold nor shown, while blocking failed aspects
 * and budget overruns still fail the status.
 */
export function describeCommitStatus(
  result: AuditResult,
  threshold: number | undefined,
  budgetOverruns: ReadonlyArray<BudgetOverrun>,
  blockingFailedAspects: ReadonlyArray<GatedAspect>,
): CommitStatusOutcome {
  const hasScore = !hasNoAuditResult(result);
  const isBelowThreshold = hasScore && threshold !== undefined && result.overallScore < threshold;

  const failureReasons: Array<string> = [];
  if (threshold !== undefined && isBelowThreshold) {
    failureReasons.push(`below threshold ${threshold.toString()}`);
  }
  if (budgetOverruns.length > 0) {
    failureReasons.push(
      `over budget: ${budgetOverruns.map((overrun) => overrun.label).join(', ')}`,
    );
  }
  const notRun = blockingFailedAspects.filter((aspect) => aspect.isPartialAnalysis !== true);
  const incomplete = blockingFailedAspects.filter((aspect) => aspect.isPartialAnalysis === true);
  if (notRun.length > 0) {
    failureReasons.push(`did not run: ${notRun.map((aspect) => aspect.aspectName).join(', ')}`);
  }
  if (incomplete.length > 0) {
    failureReasons.push(
      `incomplete AI analysis: ${incomplete.map((aspect) => aspect.aspectName).join(', ')}`,
    );
  }

  const scoreText = hasScore
    ? `Score: ${result.overallScore.toString()}/100`
    : 'No score: no aspect produced a result';
  return {
    isFailed: failureReasons.length > 0,
    description:
      failureReasons.length > 0 ? `${scoreText} (${failureReasons.join('; ')})` : scoreText,
  };
}

/**
 * Sets a real GitHub commit status check or Azure DevOps PR status check for the audit result,
 * independent of the chosen --report format.
 */
export async function setPullRequestCommitStatus(
  result: AuditResult,
  project: ProjectInfo,
  totalProjects: number,
  options: CliOptions,
  budgetOverruns: ReadonlyArray<BudgetOverrun>,
  blockingFailedAspects: ReadonlyArray<GatedAspect> = [],
): Promise<void> {
  if (options.setCommitStatus !== true) return;

  const rawThreshold = options.failUnder === undefined ? undefined : Number(options.failUnder);
  const threshold =
    rawThreshold !== undefined && !Number.isNaN(rawThreshold) ? rawThreshold : undefined;
  const { isFailed, description } = describeCommitStatus(
    result,
    threshold,
    budgetOverruns,
    blockingFailedAspects,
  );

  const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
  const context = totalProjects > 1 ? `tech-audit/${safeProjectName}` : 'tech-audit';

  const { resolveAzureDevOpsToken, detectAzureRepoFromGitRemote, createAzurePullRequestStatus } =
    await import('../utils/azureDevopsApi');
  const azureToken = resolveAzureDevOpsToken(options.azureToken);

  if (
    azureToken &&
    (options.report === 'azure-inline-all' ||
      options.report === 'azure-inline-select' ||
      options.azureToken !== undefined ||
      options.pullRequestUrl?.includes('dev.azure.com') ||
      options.pullRequestUrl?.includes('visualstudio.com'))
  ) {
    let repoContext;
    try {
      repoContext = detectAzureRepoFromGitRemote(project.path);
    } catch (error) {
      console.warn(
        chalk.yellow('Warning: Could not determine Azure DevOps repo context. Skipping.'),
        error,
      );
      return;
    }

    const prNumber = options.pullRequestNumber ? Number(options.pullRequestNumber) : undefined;
    if (!prNumber) {
      console.warn(
        chalk.yellow('Warning: PR number required for Azure DevOps PR status. Skipping.'),
      );
      return;
    }

    try {
      await createAzurePullRequestStatus({
        organizationUrl: repoContext.organizationUrl,
        project: repoContext.project,
        repo: repoContext.repo,
        prNumber,
        token: azureToken,
        state: isFailed ? 'failed' : 'succeeded',
        description: description.slice(0, 140),
        contextName: context,
      });
      console.log(chalk.green('Azure DevOps PR status posted.'));
    } catch (error) {
      console.error(chalk.red('Failed to set Azure DevOps PR status:'), error);
    }
    return;
  }

  const { resolveGitlabToken, detectGitlabRepoFromGitRemote, createGitlabCommitStatus } =
    await import('../utils/gitlabApi');
  const gitlabToken = resolveGitlabToken(options.gitlabToken);

  if (
    gitlabToken &&
    (options.report === 'gitlab-inline-all' ||
      options.report === 'gitlab-inline-select' ||
      options.gitlabToken !== undefined ||
      options.pullRequestUrl?.includes('/-/merge_requests/'))
  ) {
    let gitlabRepoContext;
    try {
      gitlabRepoContext = detectGitlabRepoFromGitRemote(project.path);
    } catch (error) {
      console.warn(
        chalk.yellow('Warning: Could not determine GitLab repo context. Skipping.'),
        error,
      );
      return;
    }

    if (!options.pullRequestNumber) {
      console.warn(chalk.yellow('Warning: MR number required for GitLab commit status. Skipping.'));
      return;
    }
    const mrIid = Number(options.pullRequestNumber);

    let sha: string | undefined;
    try {
      const { fetchGitlabMergeRequestInfo } = await import('../utils/gitlabApi');
      const mrInfo = await fetchGitlabMergeRequestInfo(
        gitlabRepoContext.host,
        gitlabRepoContext.projectPath,
        mrIid,
        gitlabToken,
      );
      sha = mrInfo.headSha;
    } catch (error) {
      console.warn(
        chalk.yellow(
          'Warning: Could not fetch MR head SHA from GitLab, falling back to local HEAD.',
        ),
        error,
      );
      sha = await resolveLocalHeadCommitSha(project.path);
    }
    if (!sha) {
      console.warn(chalk.yellow('Warning: Could not resolve HEAD commit SHA. Skipping.'));
      return;
    }

    try {
      await createGitlabCommitStatus({
        host: gitlabRepoContext.host,
        projectPath: gitlabRepoContext.projectPath,
        sha,
        token: gitlabToken,
        state: isFailed ? 'failed' : 'success',
        description: description.slice(0, 140),
        contextName: context,
      });
      console.log(chalk.green('GitLab commit status posted.'));
    } catch (error) {
      console.error(chalk.red('Failed to set GitLab commit status:'), error);
    }
    return;
  }

  const { resolveBitbucketToken, detectBitbucketRepoFromGitRemote, createBitbucketCommitStatus } =
    await import('../utils/bitbucketApi');
  const bitbucketToken = resolveBitbucketToken(options.bitbucketToken);

  if (
    bitbucketToken &&
    (options.report === 'bitbucket-inline-all' ||
      options.report === 'bitbucket-inline-select' ||
      options.bitbucketToken !== undefined ||
      options.pullRequestUrl?.includes('bitbucket.org'))
  ) {
    let bitbucketRepoContext;
    try {
      bitbucketRepoContext = detectBitbucketRepoFromGitRemote(project.path);
    } catch (error) {
      console.warn(
        chalk.yellow('Warning: Could not determine Bitbucket repo context. Skipping.'),
        error,
      );
      return;
    }

    if (!options.pullRequestNumber) {
      console.warn(
        chalk.yellow('Warning: PR number required for Bitbucket commit status. Skipping.'),
      );
      return;
    }
    const bitbucketPrId = Number(options.pullRequestNumber);

    let sha: string | undefined;
    try {
      const { fetchBitbucketPullRequestInfo } = await import('../utils/bitbucketApi');
      const prInfo = await fetchBitbucketPullRequestInfo(
        bitbucketRepoContext.workspace,
        bitbucketRepoContext.repoSlug,
        bitbucketPrId,
        bitbucketToken,
      );
      sha = prInfo.headSha;
    } catch (error) {
      console.warn(
        chalk.yellow(
          'Warning: Could not fetch PR head SHA from Bitbucket, falling back to local HEAD.',
        ),
        error,
      );
      sha = await resolveLocalHeadCommitSha(project.path);
    }
    if (!sha) {
      console.warn(chalk.yellow('Warning: Could not resolve HEAD commit SHA. Skipping.'));
      return;
    }

    try {
      await createBitbucketCommitStatus({
        workspace: bitbucketRepoContext.workspace,
        repoSlug: bitbucketRepoContext.repoSlug,
        sha,
        token: bitbucketToken,
        state: isFailed ? 'FAILED' : 'SUCCESSFUL',
        description: description.slice(0, 140),
        name: context,
      });
      console.log(chalk.green('Bitbucket commit status posted.'));
    } catch (error) {
      console.error(chalk.red('Failed to set Bitbucket commit status:'), error);
    }
    return;
  }

  const { resolveGithubToken, detectRepoFromGitRemote, createCommitStatus } =
    await import('../utils/githubApi');

  const token = resolveGithubToken(options.githubToken);
  if (!token) {
    console.warn(
      chalk.yellow(
        'Warning: --set-commit-status requires a GitHub token (--github-token, GITHUB_TOKEN, or `gh auth login`), Azure DevOps token (--azure-token), GitLab token (--gitlab-token), or Bitbucket token (--bitbucket-token). Skipping.',
      ),
    );
    return;
  }

  let owner: string;
  let repo: string;
  try {
    ({ owner, repo } = detectRepoFromGitRemote(project.path));
  } catch (error) {
    console.warn(chalk.yellow('Warning: Could not determine GitHub owner/repo. Skipping.'), error);
    return;
  }

  const sha = await resolveHeadCommitSha(
    project.path,
    owner,
    repo,
    token,
    options.pullRequestNumber,
  );
  if (!sha) {
    console.warn(chalk.yellow('Warning: Could not resolve HEAD commit SHA. Skipping.'));
    return;
  }

  try {
    await createCommitStatus({
      owner,
      repo,
      sha,
      token,
      state: isFailed ? 'failure' : 'success',
      description: description.slice(0, 140),
      context,
    });
    console.log(chalk.green('Commit status posted.'));
  } catch (error) {
    console.error(chalk.red('Failed to set commit status:'), error);
  }
}
