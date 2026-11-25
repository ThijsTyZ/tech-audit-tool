import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CliOptions } from './options';
import {
  type FallbackPullRequestPlatform,
  type PullRequestPlatform,
  type PullRequestPlatformRegistry,
} from './pullRequestPlatform';
import { configurePullRequestPosting, selectPullRequestReportFormat } from './pullRequestPosting';

function createPlatform(id: string, credentialKey: keyof CliOptions): PullRequestPlatform {
  return {
    id,
    displayName: id,
    noun: 'PR',
    branchSources: `${id} API`,
    missingPostingCredentialsWarning: `no ${id} credentials`,
    matchesPullRequestUrl: (url) => url.startsWith(`https://${id}.test/pull/`),
    isPlatformUrl: (url) => url.includes(`${id}.test`),
    parsePullRequestUrl: (): never => {
      throw new Error('not used');
    },
    resolveCredential: (options) =>
      options[credentialKey] === undefined
        ? undefined
        : {
            storeIn: (target): void => {
              target.report = `stored-${id}`;
            },
          },
  };
}

const forge = createPlatform('forge', 'azureToken');
const fallback: FallbackPullRequestPlatform = {
  ...createPlatform('hub', 'githubToken'),
  resolveFlagSelectedPullRequest: (): never => {
    throw new Error('not used');
  },
};
const registry: PullRequestPlatformRegistry = { platforms: [forge], fallback };

describe('configurePullRequestPosting', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.stubEnv('PR_NUMBER', undefined);
    vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTID', undefined);
    vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTNUMBER', undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('posts to the platform whose pull request URL was passed', () => {
    const options: CliOptions = { azureToken: 'a', githubToken: 'g', pullRequestNumber: '3' };

    const posting = configurePullRequestPosting('https://forge.test/pull/3', options, registry);

    expect(posting.platform).toBe(forge);
    expect(posting.postingPlatform).toBe(forge);
    expect(options.report).toBe('stored-forge');
  });

  it('picks a platform that is the only one with a credential', () => {
    const posting = configurePullRequestPosting(
      undefined,
      { azureToken: 'a', pullRequestNumber: '3' },
      registry,
    );
    expect(posting.postingPlatform).toBe(forge);
  });

  it('posts to the fallback when the detected platform has no credential', () => {
    const posting = configurePullRequestPosting(
      undefined,
      { pullRequestUrl: 'https://forge.test/x', githubToken: 'g', pullRequestNumber: '3' },
      registry,
    );
    expect(posting.platform).toBe(forge);
    expect(posting.postingPlatform).toBe(fallback);
  });

  it('does not post without a pull request number', () => {
    const posting = configurePullRequestPosting(undefined, { githubToken: 'g' }, registry);
    expect(posting.platform).toBe(fallback);
    expect(posting.postingPlatform).toBeUndefined();
  });

  it('reads the pull request number from the CI environment', () => {
    vi.stubEnv('SYSTEM_PULLREQUEST_PULLREQUESTID', '12');
    const options: CliOptions = { githubToken: 'g' };

    configurePullRequestPosting(undefined, options, registry);

    expect(options.pullRequestNumber).toBe('12');
  });
});

describe('selectPullRequestReportFormat', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses the posting platform's inline format in a non-interactive run", async () => {
    const options: CliOptions = { nonInteractive: true };
    await selectPullRequestReportFormat(
      {
        platform: forge,
        postingPlatform: forge,
        pullRequestNumber: '3',
        credentials: new Map(),
      },
      options,
    );
    expect(options.report).toBe('forge-inline-all');
  });

  it('uses markdown in a non-interactive run that cannot post', async () => {
    const options: CliOptions = { nonInteractive: true };
    await selectPullRequestReportFormat(
      {
        platform: fallback,
        postingPlatform: undefined,
        pullRequestNumber: undefined,
        credentials: new Map(),
      },
      options,
    );
    expect(options.report).toBe('markdown');
  });

  it('keeps a report format that was passed', async () => {
    const options: CliOptions = { report: 'html', nonInteractive: true };
    await selectPullRequestReportFormat(
      {
        platform: forge,
        postingPlatform: forge,
        pullRequestNumber: '3',
        credentials: new Map(),
      },
      options,
    );
    expect(options.report).toBe('html');
  });
});
