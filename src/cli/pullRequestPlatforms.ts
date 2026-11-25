import { azureDevOpsPlatform } from './azureDevOpsPlatform';
import { bitbucketPlatform } from './bitbucketPlatform';
import { githubPlatform } from './githubPlatform';
import { gitlabPlatform } from './gitlabPlatform';
import { type PullRequestPlatformRegistry } from './pullRequestPlatform';

/**
 * The platforms the PR review supports. A new platform is one module implementing
 * `PullRequestPlatform`, registered here; the order decides which platform wins when a URL or
 * credential matches several.
 */
export const pullRequestPlatformRegistry: PullRequestPlatformRegistry = {
  platforms: [azureDevOpsPlatform, gitlabPlatform, bitbucketPlatform],
  fallback: githubPlatform,
};
