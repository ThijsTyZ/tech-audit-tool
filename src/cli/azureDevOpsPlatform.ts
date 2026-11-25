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
  type AzurePrInfo,
  buildAzureAuthHeader,
  fetchAzurePrBranchesWithAzCli,
  fetchAzurePullRequestInfo,
  parseAzureDevOpsPrUrl,
  resolveAzureDevOpsToken,
} from '../utils/azureDevopsApi';
import { findLocalProjectByAzureRepo } from '../utils/projectHistory';

const azurePullRequestUrlPattern =
  /^https?:\/\/(?:dev\.azure\.com|[^.]+\.visualstudio\.com)\/.+\/_git\/.+\/pullrequest\/\d+/;
const azureHostPattern = /^https?:\/\/(?:dev\.azure\.com|[^.]+\.visualstudio\.com)/;

function storeToken(token: string): (options: CliOptions) => void {
  return (options) => {
    options.azureToken = token;
  };
}

function createRemoteAccess(target: AzurePrInfo, token: string): PullRequestRemoteAccess {
  return {
    authHeader: buildAzureAuthHeader(token),
    fetchPullRequest: () =>
      fetchAzurePullRequestInfo(
        target.organizationUrl,
        target.project,
        target.repo,
        target.prNumber,
        token,
      ),
    storeIn: storeToken(token),
  };
}

export const azureDevOpsPlatform: PullRequestPlatform = {
  id: 'azure',
  displayName: 'Azure DevOps',
  noun: 'PR',
  branchSources: 'Azure API or az CLI',
  missingPostingCredentialsWarning:
    'Warning: No Azure DevOps token found. Set AZURE_DEVOPS_TOKEN, SYSTEM_ACCESSTOKEN, ' +
    'pass --azure-token, or run `az login` to post PR comments.',
  matchesPullRequestUrl: (url) => azurePullRequestUrlPattern.test(url),
  isPlatformUrl: (url) => azureHostPattern.test(url),
  parsePullRequestUrl: (url): PullRequestReference => {
    const target = parseAzureDevOpsPrUrl(url);
    const { organizationUrl, project, repo, prNumber } = target;
    return {
      number: prNumber,
      repositoryLabel: `${project}/${repo}`,
      missingCloneCredentialsMessage:
        'Error: No local checkout found for Azure DevOps repo ' +
        `"${repo}" and an Azure DevOps token is required to clone. ` +
        'Provide via --azure-token, AZURE_DEVOPS_TOKEN, SYSTEM_ACCESSTOKEN, `az login`, ' +
        'or run from within the project directory.',
      findLocalCheckout: () => findLocalProjectByAzureRepo(repo),
      resolveLocalBranches: async (
        localPath,
        options,
      ): Promise<PullRequestBranches | undefined> => {
        const token = resolveAzureDevOpsToken(options.azureToken);
        if (token) options.azureToken = token;
        const branches = token
          ? await fetchBranchesOrUndefined(() =>
              fetchAzurePullRequestInfo(organizationUrl, project, repo, prNumber, token),
            )
          : undefined;
        return branches ?? fetchAzurePrBranchesWithAzCli(prNumber, organizationUrl, localPath);
      },
      resolveRemoteAccess: (options): PullRequestRemoteAccess | undefined => {
        const token = resolveAzureDevOpsToken(options.azureToken);
        return token ? createRemoteAccess(target, token) : undefined;
      },
    };
  },
  resolveCredential: (options): PullRequestCredential | undefined => {
    const token = resolveAzureDevOpsToken(options.azureToken);
    return token ? { storeIn: storeToken(token) } : undefined;
  },
};
