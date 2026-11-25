import { type CliOptions } from './options';
import {
  type FallbackPullRequestPlatform,
  type FlagSelectedPullRequest,
  type PullRequestBranches,
  type PullRequestCredential,
  type PullRequestReference,
  type PullRequestRemoteAccess,
  exitWithError,
} from './pullRequestPlatform';
import {
  buildGithubGitAuthHeader,
  detectRepoFromGitRemote,
  fetchPrBranchesWithGhCli,
  fetchPullRequestInfo,
  parseGithubPrUrl,
  resolveGithubToken,
} from '../utils/githubApi';
import { findLocalProjectByRepo } from '../utils/projectHistory';

const githubPullRequestUrlPattern = /^https?:\/\/github\.com\/.+\/pull\/\d+/;

function createRemoteAccess(
  owner: string,
  repo: string,
  number: number,
  token: string,
): PullRequestRemoteAccess {
  return {
    authHeader: buildGithubGitAuthHeader(token),
    fetchPullRequest: () => fetchPullRequestInfo(owner, repo, number, token),
    storeIn: (options): void => {
      options.githubToken = token;
    },
  };
}

function parseRepoOption(repoOption: string): { readonly owner: string; readonly repo: string } {
  const [owner, repo, ...rest] = repoOption.split('/');
  if (rest.length > 0 || !owner || !repo) {
    exitWithError('Error: --repo must be in the format owner/repo');
  }
  return { owner, repo };
}

function resolveFlagSelectedPullRequest(options: CliOptions): FlagSelectedPullRequest {
  const token = resolveGithubToken(options.githubToken);
  if (!token) {
    exitWithError(
      'Error: a GitHub token is required for remote PR review. ' +
        'Provide via --github-token, GITHUB_TOKEN, or `gh auth login`.',
    );
  }

  let target: { readonly owner: string; readonly repo: string; readonly prNumber: number };
  if (options.pullRequestUrl) {
    target = parseGithubPrUrl(options.pullRequestUrl);
  } else if (options.repo) {
    target = { ...parseRepoOption(options.repo), prNumber: Number(options.pullRequestNumber) };
  } else {
    target = {
      ...detectRepoFromGitRemote(process.cwd()),
      prNumber: Number(options.pullRequestNumber),
    };
  }

  if (Number.isNaN(target.prNumber) || target.prNumber <= 0) {
    exitWithError('Error: Invalid PR number');
  }

  return {
    number: target.prNumber,
    repositoryLabel: `${target.owner}/${target.repo}`,
    access: createRemoteAccess(target.owner, target.repo, target.prNumber, token),
  };
}

export const githubPlatform: FallbackPullRequestPlatform = {
  id: 'github',
  displayName: 'GitHub',
  noun: 'PR',
  branchSources: 'gh CLI',
  missingPostingCredentialsWarning:
    'Warning: No GitHub token found. Set GITHUB_TOKEN, pass --github-token, ' +
    'or run `gh auth login` to post PR comments.',
  matchesPullRequestUrl: (url) => githubPullRequestUrlPattern.test(url),
  isPlatformUrl: (url) => githubPullRequestUrlPattern.test(url),
  parsePullRequestUrl: (url): PullRequestReference => {
    const { owner, repo, prNumber } = parseGithubPrUrl(url);
    return {
      number: prNumber,
      repositoryLabel: `${owner}/${repo}`,
      missingCloneCredentialsMessage:
        'Error: No local checkout found for ' +
        `${owner}/${repo} and a GitHub token is required to clone. ` +
        'Provide via --github-token, GITHUB_TOKEN, `gh auth login`, ' +
        'or run from within the project directory.',
      findLocalCheckout: () => findLocalProjectByRepo(owner, repo),
      resolveLocalBranches: (localPath, options): Promise<PullRequestBranches | undefined> => {
        const branches = fetchPrBranchesWithGhCli(prNumber, owner, repo, localPath);
        if (branches) {
          // Set for posting comments when a token is available.
          const token = resolveGithubToken(options.githubToken);
          if (token) options.githubToken = token;
        }
        return Promise.resolve(branches);
      },
      resolveRemoteAccess: (options): PullRequestRemoteAccess | undefined => {
        const token = resolveGithubToken(options.githubToken);
        return token ? createRemoteAccess(owner, repo, prNumber, token) : undefined;
      },
    };
  },
  resolveCredential: (options): PullRequestCredential | undefined => {
    const token = resolveGithubToken(options.githubToken);
    return token
      ? {
          storeIn: (target): void => {
            target.githubToken = token;
          },
        }
      : undefined;
  },
  resolveFlagSelectedPullRequest,
};
