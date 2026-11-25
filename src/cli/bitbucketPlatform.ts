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
  type BitbucketPrInfo,
  type BitbucketResolvedToken,
  buildBitbucketGitAuthHeader,
  fetchBitbucketPullRequestInfo,
  parseBitbucketPrUrl,
  resolveBitbucketToken,
} from '../utils/bitbucketApi';
import { findLocalProjectByBitbucketRepo } from '../utils/projectHistory';
import { type GenericPullRequestInfo } from '../utils/repoCloner';

const bitbucketPullRequestUrlPattern = /^https?:\/\/bitbucket\.org\/.+\/pull-requests\/\d+/;

/**
 * Only a bearer-style token collapses to a single string that --bitbucket-token/BITBUCKET_TOKEN
 * can round-trip through; basic-auth credentials (BITBUCKET_EMAIL + BITBUCKET_API_TOKEN) stay in
 * the environment and are re-resolved from there downstream.
 */
function storeToken(token: BitbucketResolvedToken): (options: CliOptions) => void {
  return (options) => {
    if (token.kind === 'bearer') options.bitbucketToken = token.token;
  };
}

function createRemoteAccess(
  target: BitbucketPrInfo,
  token: BitbucketResolvedToken,
): PullRequestRemoteAccess {
  return {
    authHeader: buildBitbucketGitAuthHeader(token),
    fetchPullRequest: async (): Promise<GenericPullRequestInfo> => {
      const info = await fetchBitbucketPullRequestInfo(
        target.workspace,
        target.repoSlug,
        target.prId,
        token,
      );
      return { ...info, number: info.id };
    },
    storeIn: storeToken(token),
  };
}

export const bitbucketPlatform: PullRequestPlatform = {
  id: 'bitbucket',
  displayName: 'Bitbucket',
  noun: 'PR',
  // Bitbucket has no CLI fallback to try.
  branchSources: 'Bitbucket API',
  missingPostingCredentialsWarning:
    'Warning: No Bitbucket credentials found. Set BITBUCKET_TOKEN, or BITBUCKET_EMAIL ' +
    '+ BITBUCKET_API_TOKEN, or pass --bitbucket-token to post PR comments.',
  matchesPullRequestUrl: (url) => bitbucketPullRequestUrlPattern.test(url),
  isPlatformUrl: (url) => url.includes('bitbucket.org'),
  parsePullRequestUrl: (url): PullRequestReference => {
    const target = parseBitbucketPrUrl(url);
    const { workspace, repoSlug, prId } = target;
    return {
      number: prId,
      repositoryLabel: `${workspace}/${repoSlug}`,
      missingCloneCredentialsMessage:
        'Error: No local checkout found for Bitbucket repo ' +
        `"${repoSlug}" and Bitbucket credentials are required to clone. ` +
        'Provide via --bitbucket-token, BITBUCKET_TOKEN, or ' +
        'BITBUCKET_EMAIL + BITBUCKET_API_TOKEN, ' +
        'or run from within the project directory.',
      findLocalCheckout: () => findLocalProjectByBitbucketRepo(workspace, repoSlug),
      resolveLocalBranches: async (
        _localPath,
        options,
      ): Promise<PullRequestBranches | undefined> => {
        const token = resolveBitbucketToken(options.bitbucketToken);
        if (!token) return undefined;
        storeToken(token)(options);
        return fetchBranchesOrUndefined(() =>
          fetchBitbucketPullRequestInfo(workspace, repoSlug, prId, token),
        );
      },
      resolveRemoteAccess: (options): PullRequestRemoteAccess | undefined => {
        const token = resolveBitbucketToken(options.bitbucketToken);
        return token ? createRemoteAccess(target, token) : undefined;
      },
    };
  },
  resolveCredential: (options): PullRequestCredential | undefined => {
    const token = resolveBitbucketToken(options.bitbucketToken);
    return token ? { storeIn: storeToken(token) } : undefined;
  },
};
