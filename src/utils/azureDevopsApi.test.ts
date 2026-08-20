import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildAzureAuthHeader,
  createAzurePrThread,
  createAzurePullRequestStatus,
  detectAzureRepoFromGitRemote,
  fetchAzurePrBranchesWithAzCli,
  fetchAzurePrChangedFiles,
  fetchAzurePrThreads,
  fetchAzurePullRequestInfo,
  normalizeOrganizationUrl,
  parseAzureDevOpsPrUrl,
  parseAzureRepoContextFromRemote,
  parseAzureRepoFromRemote,
  resolveAzureDevOpsToken,
  stripRefsHeads,
} from './azureDevopsApi';

const { mockExecFileSync } = vi.hoisted(() => ({
  mockExecFileSync: vi.fn(),
}));

vi.mock('node:child_process', () => ({
  execFileSync: mockExecFileSync,
}));

describe('azureDevopsApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['AZURE_DEVOPS_TOKEN'];
    delete process.env['AZURE_DEVOPS_EXT_PAT'];
    delete process.env['AZURE_TOKEN'];
    delete process.env['SYSTEM_ACCESSTOKEN'];
    delete process.env['SYSTEM_TEAMFOUNDATIONCOLLECTIONURI'];
    delete process.env['SYSTEM_COLLECTIONURI'];
    delete process.env['SYSTEM_TEAMPROJECT'];
    delete process.env['BUILD_REPOSITORY_NAME'];
  });

  describe('parseAzureDevOpsPrUrl', () => {
    it('parses a standard Azure DevOps PR URL', () => {
      const result = parseAzureDevOpsPrUrl(
        'https://dev.azure.com/WasteVision/Frontend/_git/Frontend/pullrequest/23096',
      );
      expect(result).toEqual({
        organizationUrl: 'https://dev.azure.com/WasteVision',
        project: 'Frontend',
        repo: 'Frontend',
        prNumber: 23_096,
      });
    });

    it('parses a legacy visualstudio.com PR URL', () => {
      const result = parseAzureDevOpsPrUrl(
        'https://myorg.visualstudio.com/MyProject/_git/MyRepo/pullrequest/123',
      );
      expect(result).toEqual({
        organizationUrl: 'https://myorg.visualstudio.com',
        project: 'MyProject',
        repo: 'MyRepo',
        prNumber: 123,
      });
    });

    it('decodes URL-encoded project and repo names', () => {
      const result = parseAzureDevOpsPrUrl(
        'https://dev.azure.com/WasteVision/Waste%20Vision/_git/Frontend/pullrequest/23096',
      );
      expect(result.project).toBe('Waste Vision');
      expect(result.organizationUrl).toBe('https://dev.azure.com/WasteVision');
      expect(result.prNumber).toBe(23_096);
    });

    it('tolerates trailing query strings', () => {
      const result = parseAzureDevOpsPrUrl(
        'https://dev.azure.com/org/proj/_git/repo/pullrequest/42?_a=overview',
      );
      expect(result.prNumber).toBe(42);
      expect(result.repo).toBe('repo');
    });

    it('throws on a non-Azure URL', () => {
      expect(() => parseAzureDevOpsPrUrl('https://github.com/owner/repo/pull/1')).toThrow(
        /Invalid Azure DevOps PR URL/,
      );
    });

    it('throws on a malformed Azure URL', () => {
      expect(() => parseAzureDevOpsPrUrl('https://dev.azure.com/org/proj/_git/repo')).toThrow(
        /Invalid Azure DevOps PR URL/,
      );
    });

    it('throws the validation error on malformed percent-encoding', () => {
      expect(() =>
        parseAzureDevOpsPrUrl('https://dev.azure.com/org/bad%ZZ/_git/repo/pullrequest/1'),
      ).toThrow(/Invalid Azure DevOps PR URL/);
    });
  });

  describe('normalizeOrganizationUrl', () => {
    it('prepends https://dev.azure.com/ to a bare organization name', () => {
      expect(normalizeOrganizationUrl('my-org')).toBe('https://dev.azure.com/my-org');
    });

    it('preserves full https URL and strips trailing slash', () => {
      expect(normalizeOrganizationUrl('https://dev.azure.com/my-org/')).toBe(
        'https://dev.azure.com/my-org',
      );
    });
  });

  describe('buildAzureAuthHeader', () => {
    it('formats a standard PAT as Basic base64(:token)', () => {
      const token = 'my-secret-pat';
      const expectedBase64 = Buffer.from(':my-secret-pat').toString('base64');
      expect(buildAzureAuthHeader(token)).toBe(`Basic ${expectedBase64}`);
    });

    it('keeps existing Bearer prefix intact', () => {
      expect(buildAzureAuthHeader('Bearer token123')).toBe('Bearer token123');
    });

    it('keeps existing Basic prefix intact', () => {
      expect(buildAzureAuthHeader('Basic abc123==')).toBe('Basic abc123==');
    });

    it('detects JWT tokens with two dots and prefixes with Bearer', () => {
      const jwt = 'header.payload.signature';
      expect(buildAzureAuthHeader(jwt)).toBe(`Bearer ${jwt}`);
    });
  });

  describe('stripRefsHeads', () => {
    it('strips the refs/heads/ prefix', () => {
      expect(stripRefsHeads('refs/heads/main')).toBe('main');
    });

    it('keeps nested branch names intact', () => {
      expect(stripRefsHeads('refs/heads/feature/foo')).toBe('feature/foo');
    });

    it('leaves a bare branch name unchanged', () => {
      expect(stripRefsHeads('main')).toBe('main');
    });
  });

  describe('parseAzureRepoFromRemote and parseAzureRepoContextFromRemote', () => {
    it('parses an HTTPS Azure DevOps remote', () => {
      const remote = 'https://WasteVision@dev.azure.com/WasteVision/Frontend/_git/Frontend';
      expect(parseAzureRepoFromRemote(remote)).toBe('Frontend');
      expect(parseAzureRepoContextFromRemote(remote)).toEqual({
        organizationUrl: 'https://dev.azure.com/WasteVision',
        project: 'Frontend',
        repo: 'Frontend',
      });
    });

    it('parses an HTTPS remote with a .git suffix', () => {
      const remote = 'https://dev.azure.com/org/project/_git/my-repo.git';
      expect(parseAzureRepoFromRemote(remote)).toBe('my-repo');
      expect(parseAzureRepoContextFromRemote(remote)).toEqual({
        organizationUrl: 'https://dev.azure.com/org',
        project: 'project',
        repo: 'my-repo',
      });
    });

    it('parses an SSH Azure DevOps remote', () => {
      const remote = 'git@ssh.dev.azure.com:v3/org/project/my-repo';
      expect(parseAzureRepoFromRemote(remote)).toBe('my-repo');
      expect(parseAzureRepoContextFromRemote(remote)).toEqual({
        organizationUrl: 'https://dev.azure.com/org',
        project: 'project',
        repo: 'my-repo',
      });
    });

    it('parses visualstudio.com remote', () => {
      const remote = 'https://myorg.visualstudio.com/myproject/_git/myrepo.git';
      expect(parseAzureRepoFromRemote(remote)).toBe('myrepo');
      expect(parseAzureRepoContextFromRemote(remote)).toEqual({
        organizationUrl: 'https://myorg.visualstudio.com',
        project: 'myproject',
        repo: 'myrepo',
      });
    });

    it('parses legacy visualstudio.com SSH remote', () => {
      const remote = 'myorg@vs-ssh.visualstudio.com:v3/myorg/myproject/myrepo';
      expect(parseAzureRepoFromRemote(remote)).toBe('myrepo');
      expect(parseAzureRepoContextFromRemote(remote)).toEqual({
        organizationUrl: 'https://myorg.visualstudio.com',
        project: 'myproject',
        repo: 'myrepo',
      });
    });

    it('parses legacy visualstudio.com SSH remote with ssh:// scheme and .git suffix', () => {
      const remote = 'ssh://myorg@vs-ssh.visualstudio.com:v3/myorg/myproject/myrepo.git';
      expect(parseAzureRepoFromRemote(remote)).toBe('myrepo');
      expect(parseAzureRepoContextFromRemote(remote)).toEqual({
        organizationUrl: 'https://myorg.visualstudio.com',
        project: 'myproject',
        repo: 'myrepo',
      });
    });

    it('returns undefined for a GitHub remote', () => {
      expect(parseAzureRepoFromRemote('git@github.com:owner/repo.git')).toBeUndefined();
      expect(parseAzureRepoContextFromRemote('git@github.com:owner/repo.git')).toBeUndefined();
    });
  });

  describe('detectAzureRepoFromGitRemote', () => {
    it('detects repo from git remote url', () => {
      mockExecFileSync.mockReturnValue('https://dev.azure.com/myorg/myproject/_git/myrepo\n');
      const context = detectAzureRepoFromGitRemote('/path/to/repo');
      expect(context).toEqual({
        organizationUrl: 'https://dev.azure.com/myorg',
        project: 'myproject',
        repo: 'myrepo',
      });
    });

    it('falls back to Azure Pipelines environment variables', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('Not a git repo');
      });
      process.env['SYSTEM_TEAMFOUNDATIONCOLLECTIONURI'] = 'https://dev.azure.com/ci-org/';
      process.env['SYSTEM_TEAMPROJECT'] = 'ci-project';
      process.env['BUILD_REPOSITORY_NAME'] = 'ci-project/ci-repo';

      const context = detectAzureRepoFromGitRemote('/some/path');
      expect(context).toEqual({
        organizationUrl: 'https://dev.azure.com/ci-org',
        project: 'ci-project',
        repo: 'ci-repo',
      });
    });

    it('throws when neither git remote nor env vars are available', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('Not a git repo');
      });
      expect(() => detectAzureRepoFromGitRemote('/some/path')).toThrow(
        /Could not detect Azure DevOps repository/,
      );
    });
  });

  describe('resolveAzureDevOpsToken', () => {
    it('returns explicit token when provided', () => {
      expect(resolveAzureDevOpsToken('explicit-token')).toBe('explicit-token');
    });

    it('returns AZURE_DEVOPS_TOKEN when set', () => {
      process.env['AZURE_DEVOPS_TOKEN'] = 'env-token';
      expect(resolveAzureDevOpsToken()).toBe('env-token');
    });

    it('returns SYSTEM_ACCESSTOKEN when set', () => {
      process.env['SYSTEM_ACCESSTOKEN'] = 'system-token';
      expect(resolveAzureDevOpsToken()).toBe('system-token');
    });

    it('falls back to az account get-access-token', () => {
      mockExecFileSync.mockReturnValue(JSON.stringify({ accessToken: 'az-access-token' }));
      expect(resolveAzureDevOpsToken()).toBe('az-access-token');
      expect(mockExecFileSync).toHaveBeenCalledWith(
        'az',
        ['account', 'get-access-token', '--resource', '499b84ac-1321-427f-aa17-267ca6975798'],
        expect.any(Object),
      );
    });

    it('returns undefined when no token is available and az fails', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('az command failed');
      });
      expect(resolveAzureDevOpsToken()).toBeUndefined();
    });
  });

  describe('fetchAzurePullRequestInfo', () => {
    it('fetches PR metadata via REST API', async () => {
      const mockResponse = {
        pullRequestId: 123,
        title: 'Feature PR',
        description: 'PR description',
        sourceRefName: 'refs/heads/feature/login',
        targetRefName: 'refs/heads/main',
        lastMergeSourceCommit: { commitId: 'abcdef123456' },
        repository: {
          id: 'repo-id',
          name: 'my-repo',
          remoteUrl: 'https://dev.azure.com/org/project/_git/my-repo',
          project: { id: 'proj-id', name: 'my-project' },
        },
      };

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: vi.fn().mockResolvedValue(mockResponse),
        }),
      );

      const result = await fetchAzurePullRequestInfo(
        'https://dev.azure.com/org',
        'my-project',
        'my-repo',
        123,
        'test-pat',
      );

      expect(result).toEqual({
        number: 123,
        title: 'Feature PR',
        description: 'PR description',
        baseBranch: 'main',
        headBranch: 'feature/login',
        headSha: 'abcdef123456',
        organizationUrl: 'https://dev.azure.com/org',
        project: 'my-project',
        repo: 'my-repo',
        cloneUrl: 'https://dev.azure.com/org/project/_git/my-repo',
        isFromFork: false,
      });
    });

    it('throws error when API call fails', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 404,
          statusText: 'Not Found',
          text: vi.fn().mockResolvedValue('PR not found'),
        }),
      );

      await expect(
        fetchAzurePullRequestInfo(
          'https://dev.azure.com/org',
          'my-project',
          'my-repo',
          999,
          'test-pat',
        ),
      ).rejects.toThrow(/Azure DevOps API error: 404 Not Found/);
    });
  });

  describe('fetchAzurePrChangedFiles', () => {
    it('fetches changed files from the latest iteration', async () => {
      const mockIterations = {
        value: [{ id: 1 }, { id: 2 }],
      };
      const mockChanges = {
        changeEntries: [
          { changeId: 1, item: { path: '/src/index.ts', isFolder: false } },
          { changeId: 2, item: { path: '/src/components', isFolder: true } },
          { changeId: 3, item: { path: '/package.json', isFolder: false } },
        ],
      };

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(mockIterations),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(mockChanges),
        });

      vi.stubGlobal('fetch', fetchMock);

      const files = await fetchAzurePrChangedFiles(
        'https://dev.azure.com/org',
        'project',
        'repo',
        42,
        'token',
      );

      expect(files).toEqual(new Set(['src/index.ts', 'package.json']));
    });

    it('paginates across multiple pages of changed files using nextSkip and nextTop', async () => {
      const mockIterations = {
        value: [{ id: 1 }],
      };
      const page1Changes = {
        changeEntries: [{ changeId: 1, item: { path: '/src/file1.ts', isFolder: false } }],
        nextSkip: 1,
        nextTop: 1,
      };
      const page2Changes = {
        changeEntries: [{ changeId: 2, item: { path: '/src/file2.ts', isFolder: false } }],
      };

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(mockIterations),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(page1Changes),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: vi.fn().mockResolvedValue(page2Changes),
        });

      vi.stubGlobal('fetch', fetchMock);

      const files = await fetchAzurePrChangedFiles(
        'https://dev.azure.com/org',
        'project',
        'repo',
        42,
        'token',
      );

      expect(files).toEqual(new Set(['src/file1.ts', 'src/file2.ts']));
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock).toHaveBeenNthCalledWith(
        3,
        expect.stringContaining('&$skip=1&$top=1'),
        expect.any(Object),
      );
    });
  });

  describe('fetchAzurePrThreads and createAzurePrThread', () => {
    it('fetches existing active threads', async () => {
      const mockThreads = {
        value: [
          {
            id: 1,
            status: 1,
            comments: [{ id: 10, content: 'Nice code <!-- tech-audit:abc123456789 -->' }],
            isDeleted: false,
          },
          {
            id: 2,
            isDeleted: true,
          },
        ],
      };

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: vi.fn().mockResolvedValue(mockThreads),
        }),
      );

      const threads = await fetchAzurePrThreads(
        'https://dev.azure.com/org',
        'project',
        'repo',
        42,
        'token',
      );

      expect(threads).toHaveLength(1);
      expect(threads[0]?.id).toBe(1);
    });

    it('creates a new thread', async () => {
      const mockCreatedThread = {
        id: 5,
        status: 1,
        comments: [{ id: 50, content: 'New comment' }],
      };

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue(mockCreatedThread),
      });

      vi.stubGlobal('fetch', fetchMock);

      const result = await createAzurePrThread(
        'https://dev.azure.com/org',
        'project',
        'repo',
        42,
        'token',
        {
          comments: [{ content: 'New comment' }],
          status: 1,
          threadContext: {
            filePath: '/src/file.ts',
            rightFileStart: { line: 10, offset: 1 },
            rightFileEnd: { line: 10, offset: 1 },
          },
        },
      );

      expect(result.id).toBe(5);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://dev.azure.com/org/project/_apis/git/repositories/repo/pullRequests/42/threads?api-version=7.1-preview.1',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('/src/file.ts') as unknown as string,
        }),
      );
    });
  });

  describe('createAzurePullRequestStatus', () => {
    it('posts status check to Azure DevOps PR', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({}),
      });

      vi.stubGlobal('fetch', fetchMock);

      await createAzurePullRequestStatus({
        organizationUrl: 'https://dev.azure.com/org',
        project: 'project',
        repo: 'repo',
        prNumber: 42,
        token: 'token',
        state: 'succeeded',
        description: 'Score: 90/100',
      });

      expect(fetchMock).toHaveBeenCalledWith(
        'https://dev.azure.com/org/project/_apis/git/repositories/repo/pullRequests/42/statuses?api-version=7.1-preview.1',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            state: 'succeeded',
            description: 'Score: 90/100',
            context: {
              name: 'tech-audit',
              genre: 'continuous-integration',
            },
          }),
        }),
      );
    });
  });

  describe('fetchAzurePrBranchesWithAzCli', () => {
    it('parses branches from az repos pr show JSON output', () => {
      mockExecFileSync.mockReturnValue(
        JSON.stringify({
          sourceRefName: 'refs/heads/feature/branch',
          targetRefName: 'refs/heads/main',
          title: 'PR Title',
          description: 'PR Description',
        }),
      );

      const result = fetchAzurePrBranchesWithAzCli(123, 'https://dev.azure.com/org', '/cwd');

      expect(result).toEqual({
        headBranch: 'feature/branch',
        baseBranch: 'main',
        title: 'PR Title',
        description: 'PR Description',
      });
    });

    it('returns undefined when az command fails', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('az CLI failed');
      });

      const result = fetchAzurePrBranchesWithAzCli(123, 'https://dev.azure.com/org', '/cwd');
      expect(result).toBeUndefined();
    });
  });
});
