import { type CliOptions } from './options';
import {
  type PullRequestBranches,
  type PullRequestCredential,
  type PullRequestPlatform,
  type PullRequestReference,
  type PullRequestRemoteAccess,
  fetchBranchesOrUndefined,
} from './pullRequestPlatform';
import {
  type GitlabMrInfo,
  type GitlabResolvedToken,
  buildGitlabGitAuthHeader,
  fetchGitlabMergeRequestInfo,
  fetchGitlabMrBranchesWithGlabCli,
  parseGitlabMrUrl,
  resolveGitlabToken,
} from '../utils/gitlabApi';
import { findLocalProjectByGitlabRepo } from '../utils/projectHistory';
import { type GenericPullRequestInfo } from '../utils/repoCloner';

const gitlabMergeRequestUrlPattern = /^https?:\/\/[^/]+\/.+\/-\/merge_requests\/\d+/;
const gitlabMergeRequestPathPattern = /\/-\/merge_requests\/\d+/;

function storeToken(token: GitlabResolvedToken): (options: CliOptions) => void {
  return (options) => {
    options.gitlabToken = token.token;
  };
}

function createRemoteAccess(
  target: GitlabMrInfo,
  token: GitlabResolvedToken,
): PullRequestRemoteAccess {
  return {
    authHeader: buildGitlabGitAuthHeader(token),
    fetchPullRequest: async (): Promise<GenericPullRequestInfo> => {
      const info = await fetchGitlabMergeRequestInfo(
        target.host,
        target.projectPath,
        target.mrIid,
        token,
      );
      return { ...info, number: info.iid };
    },
    storeIn: storeToken(token),
  };
}

export const gitlabPlatform: PullRequestPlatform = {
  id: 'gitlab',
  displayName: 'GitLab',
  noun: 'MR',
  branchSources: 'GitLab API or glab CLI',
  missingPostingCredentialsWarning:
    'Warning: No GitLab token found. Set GITLAB_TOKEN, ' +
    'pass --gitlab-token to post MR comments.',
  matchesPullRequestUrl: (url) => gitlabMergeRequestUrlPattern.test(url),
  isPlatformUrl: (url) => gitlabMergeRequestPathPattern.test(url),
  parsePullRequestUrl: (url): PullRequestReference => {
    const target = parseGitlabMrUrl(url);
    const { host, projectPath, mrIid } = target;
    return {
      number: mrIid,
      repositoryLabel: projectPath,
      missingCloneCredentialsMessage:
        'Error: No local checkout found for GitLab repo ' +
        `"${projectPath}" and a GitLab token is required to clone. ` +
        'Provide via --gitlab-token, GITLAB_TOKEN, ' +
        'or run from within the project directory.',
      findLocalCheckout: () => findLocalProjectByGitlabRepo(host, projectPath),
      resolveLocalBranches: async (
        localPath,
        options,
      ): Promise<PullRequestBranches | undefined> => {
        const token = resolveGitlabToken(options.gitlabToken);
        if (token) options.gitlabToken = token.token;
        const branches = token
          ? await fetchBranchesOrUndefined(() =>
              fetchGitlabMergeRequestInfo(host, projectPath, mrIid, token),
            )
          : undefined;
        return branches ?? fetchGitlabMrBranchesWithGlabCli(mrIid, localPath);
      },
      resolveRemoteAccess: (options): PullRequestRemoteAccess | undefined => {
        const token = resolveGitlabToken(options.gitlabToken);
        return token ? createRemoteAccess(target, token) : undefined;
      },
    };
  },
  resolveCredential: (options): PullRequestCredential | undefined => {
    const token = resolveGitlabToken(options.gitlabToken);
    return token ? { storeIn: storeToken(token) } : undefined;
  },
};
