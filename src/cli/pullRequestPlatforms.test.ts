import { describe, expect, it, vi } from 'vitest';

import { azureDevOpsPlatform } from './azureDevOpsPlatform';
import { bitbucketPlatform } from './bitbucketPlatform';
import { githubPlatform } from './githubPlatform';
import { gitlabPlatform } from './gitlabPlatform';
import { type PullRequestPlatform } from './pullRequestPlatform';
import { pullRequestPlatformRegistry } from './pullRequestPlatforms';

vi.mock('../utils/projectHistory', () => ({
  findLocalProjectByRepo: vi.fn(() => '/work/github'),
  findLocalProjectByAzureRepo: vi.fn(() => '/work/azure'),
  findLocalProjectByGitlabRepo: vi.fn(() => '/work/gitlab'),
  findLocalProjectByBitbucketRepo: vi.fn(() => '/work/bitbucket'),
}));

interface PlatformContract {
  readonly platform: PullRequestPlatform;
  readonly id: string;
  readonly noun: 'MR' | 'PR';
  readonly url: string;
  readonly number: number;
  readonly repositoryLabel: string;
  readonly localCheckout: string;
}

const contracts: ReadonlyArray<PlatformContract> = [
  {
    platform: githubPlatform,
    id: 'github',
    noun: 'PR',
    url: 'https://github.com/acme/widgets/pull/12',
    number: 12,
    repositoryLabel: 'acme/widgets',
    localCheckout: '/work/github',
  },
  {
    platform: azureDevOpsPlatform,
    id: 'azure',
    noun: 'PR',
    url: 'https://dev.azure.com/acme/shop/_git/widgets/pullrequest/34',
    number: 34,
    repositoryLabel: 'shop/widgets',
    localCheckout: '/work/azure',
  },
  {
    platform: gitlabPlatform,
    id: 'gitlab',
    noun: 'MR',
    url: 'https://gitlab.com/acme/widgets/-/merge_requests/56',
    number: 56,
    repositoryLabel: 'acme/widgets',
    localCheckout: '/work/gitlab',
  },
  {
    platform: bitbucketPlatform,
    id: 'bitbucket',
    noun: 'PR',
    url: 'https://bitbucket.org/acme/widgets/pull-requests/78',
    number: 78,
    repositoryLabel: 'acme/widgets',
    localCheckout: '/work/bitbucket',
  },
];

describe('pull request platforms', () => {
  it('registers every platform once, with GitHub as the fallback', () => {
    const { platforms, fallback } = pullRequestPlatformRegistry;
    expect(fallback).toBe(githubPlatform);
    expect(
      [...platforms, fallback]
        .map((platform) => platform.id)
        .toSorted((first, second) => first.localeCompare(second)),
    ).toEqual(
      contracts
        .map((contract) => contract.id)
        .toSorted((first, second) => first.localeCompare(second)),
    );
  });

  describe.each(contracts)('$id', (contract) => {
    const { platform } = contract;

    it('names its inline report formats and pull requests', () => {
      expect(platform.id).toBe(contract.id);
      expect(platform.noun).toBe(contract.noun);
    });

    it('recognises its own pull request URL and no other platform does', () => {
      expect(platform.matchesPullRequestUrl(contract.url)).toBe(true);
      expect(platform.isPlatformUrl(contract.url)).toBe(true);
      for (const other of contracts.filter((candidate) => candidate !== contract)) {
        expect(platform.matchesPullRequestUrl(other.url)).toBe(false);
      }
    });

    it('parses the pull request number, repository and local checkout from the URL', () => {
      const reference = platform.parsePullRequestUrl(contract.url);
      expect(reference.number).toBe(contract.number);
      expect(reference.repositoryLabel).toBe(contract.repositoryLabel);
      expect(reference.findLocalCheckout()).toBe(contract.localCheckout);
      expect(reference.missingCloneCredentialsMessage).toMatch(/^Error: No local checkout found/);
    });
  });
});
