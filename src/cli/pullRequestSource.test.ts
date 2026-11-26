import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type CliOptions } from './options';
import {
  type FallbackPullRequestPlatform,
  type PullRequestBranches,
  type PullRequestPlatform,
  type PullRequestPlatformRegistry,
  type PullRequestReference,
  type PullRequestRemoteAccess,
} from './pullRequestPlatform';
import { findPlatformUrl, resolvePullRequestSource } from './pullRequestSource';
import { type GenericPullRequestInfo } from '../utils/repoCloner';

const { mockExecFileSync, mockClone, mockSelectBaseBranch, mockSaveLastBaseBranch } = vi.hoisted(
  () => ({
    mockExecFileSync: vi.fn(),
    mockClone: vi.fn(),
    mockSelectBaseBranch: vi.fn(),
    mockSaveLastBaseBranch: vi.fn(),
  }),
);

vi.mock('node:child_process', () => ({ execFileSync: mockExecFileSync }));
vi.mock('../utils/repoCloner', () => ({ cloneForPullRequestReview: mockClone }));
vi.mock('./pullRequestPrompts', () => ({ selectBaseBranch: mockSelectBaseBranch }));
vi.mock('../utils/projectHistory', () => ({ saveLastBaseBranch: mockSaveLastBaseBranch }));
vi.mock('./monorepo', () => ({ selectProjectDirectory: vi.fn() }));

const remoteInfo: GenericPullRequestInfo = {
  number: 7,
  title: 'Add feature',
  description: 'Body',
  baseBranch: 'main',
  headBranch: 'feature',
  cloneUrl: 'https://example.test/repo.git',
  isFromFork: true,
};

interface FakeSetup {
  readonly localPath?: string;
  readonly branches?: PullRequestBranches;
  readonly hasCredential?: boolean;
}

function createAccess(): PullRequestRemoteAccess {
  return {
    authHeader: 'AUTHORIZATION: fake',
    fetchPullRequest: vi.fn(async () => remoteInfo),
    storeIn: (options): void => {
      options.githubToken = 'stored';
    },
  };
}

function createReference(setup: FakeSetup): PullRequestReference {
  return {
    number: 7,
    repositoryLabel: 'acme/widgets',
    missingCloneCredentialsMessage: 'no credentials',
    findLocalCheckout: () => setup.localPath,
    resolveLocalBranches: vi.fn(async () => setup.branches),
    resolveRemoteAccess: () => (setup.hasCredential === true ? createAccess() : undefined),
  };
}

function createPlatform(id: string, setup: FakeSetup = {}): PullRequestPlatform {
  return {
    id,
    displayName: id,
    noun: 'MR',
    branchSources: `${id} API`,
    missingPostingCredentialsWarning: `no ${id} credentials`,
    matchesPullRequestUrl: (url) => url.startsWith(`https://${id}.test/`),
    isPlatformUrl: (url) => url.includes(`${id}.test`),
    parsePullRequestUrl: () => createReference(setup),
    resolveCredential: () => undefined,
  };
}

function createRegistry(
  platform: PullRequestPlatform,
  fallbackSetup: FakeSetup = {},
): PullRequestPlatformRegistry {
  const fallback: FallbackPullRequestPlatform = {
    ...createPlatform('fallback', fallbackSetup),
    noun: 'PR',
    resolveFlagSelectedPullRequest: () => ({
      number: 9,
      repositoryLabel: 'acme/flags',
      access: createAccess(),
    }),
  };
  return { platforms: [platform], fallback };
}

describe('findPlatformUrl', () => {
  const registry = createRegistry(createPlatform('forge'));

  it('matches a positional or --pr-url pull request URL of a non-fallback platform', () => {
    expect(findPlatformUrl('https://forge.test/1', {}, registry)?.platform.id).toBe('forge');
    expect(
      findPlatformUrl(undefined, { pullRequestUrl: 'https://forge.test/1' }, registry)?.url,
    ).toBe('https://forge.test/1');
  });

  it('matches the fallback only for a positional URL', () => {
    expect(findPlatformUrl('https://fallback.test/1', {}, registry)?.platform.id).toBe('fallback');
    expect(
      findPlatformUrl(undefined, { pullRequestUrl: 'https://fallback.test/1' }, registry),
    ).toBeUndefined();
  });
});

describe('resolvePullRequestSource', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit ${String(code)}`);
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses the local checkout with the branches the platform resolved', async () => {
    const platform = createPlatform('forge', {
      localPath: '/work/widgets',
      branches: { baseBranch: 'main', headBranch: 'feature', title: 'Add feature' },
    });
    const options: CliOptions = {};

    const source = await resolvePullRequestSource(
      'https://forge.test/7',
      options,
      createRegistry(platform),
    );

    expect(source).toEqual({ rootDirectory: '/work/widgets', isRemoteReview: false });
    expect(options).toMatchObject({
      pullRequestBase: 'origin/main',
      pullRequestHead: 'origin/feature',
      pullRequestNumber: '7',
      pullRequestTitle: 'Add feature',
    });
    expect(mockExecFileSync).toHaveBeenCalledWith(
      'git',
      ['fetch', 'origin', '--', 'feature', 'main'],
      expect.objectContaining({ cwd: '/work/widgets' }),
    );
  });

  it('passes branch names to git as arguments, not through a shell', async () => {
    const platform = createPlatform('forge', {
      localPath: '/work/widgets',
      branches: { baseBranch: 'main', headBranch: 'feature;touch$IFS/tmp/pwned' },
    });

    await resolvePullRequestSource('https://forge.test/7', {}, createRegistry(platform));

    expect(mockExecFileSync).toHaveBeenCalledWith(
      'git',
      ['fetch', 'origin', '--', 'feature;touch$IFS/tmp/pwned', 'main'],
      expect.not.objectContaining({ shell: true }),
    );
  });

  it('falls back to selecting the base branch when the branches cannot be resolved', async () => {
    mockSelectBaseBranch.mockResolvedValue('origin/develop');
    const options: CliOptions = {};

    await resolvePullRequestSource(
      'https://forge.test/7',
      options,
      createRegistry(createPlatform('forge', { localPath: '/work/widgets' })),
    );

    expect(options).toMatchObject({
      pullRequestBase: 'origin/develop',
      pullRequestHead: 'HEAD',
      pullRequestNumber: '7',
    });
    expect(mockSaveLastBaseBranch).toHaveBeenCalledWith('/work/widgets', 'origin/develop');
  });

  it('fails a non-interactive run without --pr-base when the branches cannot be resolved', async () => {
    await expect(
      resolvePullRequestSource(
        'https://forge.test/7',
        { nonInteractive: true },
        createRegistry(createPlatform('forge', { localPath: '/work/widgets' })),
      ),
    ).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('could not determine MR branches via forge API'),
    );
  });

  it('clones the pull request when there is no local checkout', async () => {
    const cleanup = vi.fn();
    mockClone.mockResolvedValue({
      cloneDirectory: '/clones/widgets',
      baseBranchRef: 'base-ref',
      cleanup,
    });
    const options: CliOptions = { installDeps: true };

    const source = await resolvePullRequestSource(
      'https://forge.test/7',
      options,
      createRegistry(createPlatform('forge', { hasCredential: true })),
    );

    expect(source).toEqual({ rootDirectory: '/clones/widgets', isRemoteReview: true, cleanup });
    expect(mockClone).toHaveBeenCalledWith(remoteInfo, 'AUTHORIZATION: fake', {
      shouldInstallDeps: true,
      shouldAllowInstallScripts: undefined,
    });
    expect(options).toMatchObject({
      pullRequestBase: 'base-ref',
      pullRequestHead: 'HEAD',
      pullRequestNumber: '7',
      pullRequestTitle: 'Add feature',
      pullRequestDescription: 'Body',
      isForkPullRequest: true,
      githubToken: 'stored',
    });
  });

  it('exits with the platform message when it can neither find a checkout nor clone', async () => {
    await expect(
      resolvePullRequestSource('https://forge.test/7', {}, createRegistry(createPlatform('forge'))),
    ).rejects.toThrow('exit 1');
    expect(console.error).toHaveBeenCalledWith(expect.stringContaining('no credentials'));
  });

  it('clones through the fallback platform for a review selected by flags', async () => {
    mockClone.mockResolvedValue({
      cloneDirectory: '/clones/widgets',
      baseBranchRef: 'base-ref',
      cleanup: vi.fn(),
    });
    const options: CliOptions = { repo: 'acme/flags', pullRequestNumber: '9' };

    const source = await resolvePullRequestSource(
      undefined,
      options,
      createRegistry(createPlatform('forge')),
    );

    expect(source.isRemoteReview).toBe(true);
    expect(options.pullRequestNumber).toBe('9');
  });

  it('reviews a local directory with the passed base branch', async () => {
    const options: CliOptions = { pullRequestBase: 'main' };

    const source = await resolvePullRequestSource(
      '/work/widgets',
      options,
      createRegistry(createPlatform('forge')),
    );

    expect(source).toEqual({ rootDirectory: '/work/widgets', isRemoteReview: false });
    expect(options.pullRequestHead).toBe('HEAD');
    expect(mockSaveLastBaseBranch).toHaveBeenCalledWith('/work/widgets', 'main');
  });
});
