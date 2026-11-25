import { type MockInstance, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CliOptions } from './options';
import {
  type FallbackPullRequestPlatform,
  type PullRequestPlatform,
  type PullRequestPlatformRegistry,
} from './pullRequestPlatform';
import { configurePullRequestPosting, selectPullRequestReportFormat } from './pullRequestPosting';

const { mockPrompt } = vi.hoisted(() => ({ mockPrompt: vi.fn() }));

vi.mock('inquirer', () => ({ default: { prompt: mockPrompt } }));

function createPlatform(
  id: string,
  credentialKey: keyof CliOptions,
  noun: 'MR' | 'PR' = 'PR',
): PullRequestPlatform {
  return {
    id,
    displayName: id,
    noun,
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

const forge = createPlatform('forge', 'azureToken', 'MR');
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

interface PromptChoice {
  readonly name: string;
  readonly value: string;
}

function promptedChoices(): ReadonlyArray<PromptChoice> {
  const questions = mockPrompt.mock.calls[0]?.[0] as ReadonlyArray<{
    readonly choices: ReadonlyArray<PromptChoice>;
  }>;
  return questions[0]?.choices ?? [];
}

describe('selectPullRequestReportFormat', () => {
  let logSpy: MockInstance<(...data: Array<unknown>) => void>;

  beforeEach(() => {
    mockPrompt.mockReset();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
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

  it("offers the pull request platform's inline formats with its noun", async () => {
    mockPrompt.mockResolvedValue({ format: 'forge-inline-select' });
    const options: CliOptions = {};

    await selectPullRequestReportFormat(
      {
        platform: forge,
        postingPlatform: forge,
        pullRequestNumber: '3',
        credentials: new Map([[forge, { storeIn: (): void => undefined }]]),
      },
      options,
    );

    expect(promptedChoices()).toEqual([
      { name: 'Markdown', value: 'markdown' },
      { name: 'HTML', value: 'html' },
      { name: 'AI Prompt', value: 'prompt' },
      { name: 'Create MR comment for all issues', value: 'forge-inline-all' },
      { name: 'Create MR comment for selected issues', value: 'forge-inline-select' },
    ]);
    expect(options.report).toBe('forge-inline-select');
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('no forge credentials'));
  });

  it('offers the detected platform, not the fallback it posts to, and warns about its credential', async () => {
    mockPrompt.mockResolvedValue({ format: 'forge-inline-all' });
    const options: CliOptions = {};

    await selectPullRequestReportFormat(
      {
        platform: forge,
        postingPlatform: fallback,
        pullRequestNumber: '3',
        credentials: new Map<PullRequestPlatform, undefined | { storeIn: () => void }>([
          [forge, undefined],
          [fallback, { storeIn: (): void => undefined }],
        ]),
      },
      options,
    );

    const inlineValues = promptedChoices()
      .map((choice) => choice.value)
      .filter((value) => value.includes('-inline-'));
    expect(inlineValues).toEqual(['forge-inline-all', 'forge-inline-select']);
    expect(options.report).toBe('forge-inline-all');
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('no forge credentials'));
    expect(logSpy).not.toHaveBeenCalledWith(expect.stringContaining('no hub credentials'));
  });

  it('offers no inline formats without a pull request number', async () => {
    mockPrompt.mockResolvedValue({ format: 'html' });
    const options: CliOptions = {};

    await selectPullRequestReportFormat(
      {
        platform: fallback,
        postingPlatform: undefined,
        pullRequestNumber: undefined,
        credentials: new Map(),
      },
      options,
    );

    expect(promptedChoices().map((choice) => choice.value)).toEqual(['markdown', 'html', 'prompt']);
    expect(options.report).toBe('html');
  });
});
