import { execFileSync } from 'node:child_process';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildGithubGitAuthHeader,
  createCommitStatus,
  detectRepoFromGitRemote,
  fetchPrBranchesWithGhCli,
  fetchPullRequestInfo,
  parseGithubPrUrl,
  resolveGithubToken,
} from './githubApi';

vi.mock('node:child_process');

const mockExecFileSync = execFileSync as unknown as ReturnType<typeof vi.fn>;

function parseRequestBody(mockedFetch: typeof fetch): Record<string, unknown> {
  const call = vi.mocked(mockedFetch).mock.calls[0];
  const requestInit = call?.[1];
  const body = requestInit?.body;
  if (typeof body !== 'string') {
    throw new TypeError('Expected fetch to have been called with a string body');
  }
  return JSON.parse(body) as Record<string, unknown>;
}

describe('githubApi', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  describe('parseGithubPrUrl', () => {
    it('should parse a standard GitHub PR URL', () => {
      const result = parseGithubPrUrl('https://github.com/owner/repo/pull/123');
      expect(result).toEqual({ owner: 'owner', repo: 'repo', prNumber: 123 });
    });

    it('should parse a URL with trailing /files path', () => {
      const result = parseGithubPrUrl('https://github.com/owner/repo/pull/456/files');
      expect(result).toEqual({ owner: 'owner', repo: 'repo', prNumber: 456 });
    });

    it('should parse a URL with trailing /commits path', () => {
      const result = parseGithubPrUrl('https://github.com/my-org/my-repo/pull/789/commits');
      expect(result).toEqual({ owner: 'my-org', repo: 'my-repo', prNumber: 789 });
    });

    it('should parse a URL with http protocol', () => {
      const result = parseGithubPrUrl('http://github.com/owner/repo/pull/1');
      expect(result).toEqual({ owner: 'owner', repo: 'repo', prNumber: 1 });
    });

    it('should handle owner and repo with dots and underscores', () => {
      const result = parseGithubPrUrl('https://github.com/my.org/my_repo.js/pull/42');
      expect(result).toEqual({ owner: 'my.org', repo: 'my_repo.js', prNumber: 42 });
    });

    it('should throw for an invalid URL', () => {
      expect(() => parseGithubPrUrl('https://github.com/owner/repo')).toThrow(
        'Invalid GitHub PR URL',
      );
    });

    it('should throw for a non-GitHub URL', () => {
      expect(() => parseGithubPrUrl('https://gitlab.com/owner/repo/pull/123')).toThrow(
        'Invalid GitHub PR URL',
      );
    });

    it('should throw for an empty string', () => {
      expect(() => parseGithubPrUrl('')).toThrow('Invalid GitHub PR URL');
    });
  });

  describe('fetchPullRequestInfo', () => {
    beforeEach(() => {
      vi.stubGlobal('fetch', vi.fn());
    });

    it('should fetch and return pull request info for a regular PR', async () => {
      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          number: 123,
          title: 'Add new feature',
          base: {
            ref: 'main',
            repo: { clone_url: 'https://github.com/owner/repo.git' },
          },
          head: {
            ref: 'feature/foo',
            sha: 'abc123def456',
            repo: {
              clone_url: 'https://github.com/owner/repo.git',
              full_name: 'owner/repo',
            },
          },
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as unknown as Response);

      const result = await fetchPullRequestInfo('owner', 'repo', 123, 'test-token');

      expect(result).toMatchObject({
        number: 123,
        title: 'Add new feature',
        baseBranch: 'main',
        headBranch: 'feature/foo',
        headSha: 'abc123def456',
        owner: 'owner',
        repo: 'repo',
        cloneUrl: 'https://github.com/owner/repo.git',
        isFromFork: false,
      });
      expect(result.forkCloneUrl).toBeUndefined();

      expect(fetch).toHaveBeenCalledWith(
        'https://api.github.com/repos/owner/repo/pulls/123',
        expect.objectContaining({
          headers: expect.objectContaining({
            Authorization: 'token test-token',
          }) as Record<string, string>,
        }),
      );
    });

    it('should detect a fork PR and include fork clone URL', async () => {
      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          number: 456,
          title: 'Fork contribution',
          base: {
            ref: 'main',
            repo: { clone_url: 'https://github.com/owner/repo.git' },
          },
          head: {
            ref: 'feature/bar',
            sha: 'def789',
            repo: {
              clone_url: 'https://github.com/contributor/repo.git',
              full_name: 'contributor/repo',
            },
          },
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as unknown as Response);

      const result = await fetchPullRequestInfo('owner', 'repo', 456, 'test-token');

      expect(result.isFromFork).toBe(true);
      expect(result.forkCloneUrl).toBe('https://github.com/contributor/repo.git');
      expect(result.cloneUrl).toBe('https://github.com/owner/repo.git');
    });

    it('should handle a head repo that is null (deleted fork)', async () => {
      const mockResponse = {
        ok: true,
        json: vi.fn().mockResolvedValue({
          number: 789,
          title: 'Deleted fork PR',
          base: {
            ref: 'main',
            repo: { clone_url: 'https://github.com/owner/repo.git' },
          },
          head: {
            ref: 'feature/gone',
            sha: 'ghi012',
            repo: null,
          },
        }),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as unknown as Response);

      const result = await fetchPullRequestInfo('owner', 'repo', 789, 'test-token');

      expect(result.isFromFork).toBe(false);
      expect(result.forkCloneUrl).toBeUndefined();
    });

    it('should throw on API error', async () => {
      const mockResponse = {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        text: vi.fn().mockResolvedValue('{"message":"Not Found"}'),
      };
      vi.mocked(fetch).mockResolvedValue(mockResponse as unknown as Response);

      await expect(fetchPullRequestInfo('owner', 'repo', 999, 'test-token')).rejects.toThrow(
        'GitHub API error: 404 Not Found',
      );
    });
  });

  describe('createCommitStatus', () => {
    beforeEach(() => {
      vi.stubGlobal('fetch', vi.fn());
    });

    it('should POST a status to the commit statuses endpoint', async () => {
      vi.mocked(fetch).mockResolvedValue({ ok: true } as Response);

      await createCommitStatus({
        owner: 'owner',
        repo: 'repo',
        sha: 'abc123',
        token: 'test-token',
        state: 'success',
        description: 'Score: 90/100',
      });

      expect(fetch).toHaveBeenCalledWith(
        'https://api.github.com/repos/owner/repo/statuses/abc123',
        expect.objectContaining({
          method: 'POST',
          headers: expect.objectContaining({
            Authorization: 'token test-token',
          }) as Record<string, string>,
        }),
      );
      const body = parseRequestBody(fetch);
      expect(body).toEqual({
        state: 'success',
        description: 'Score: 90/100',
        context: 'tech-audit',
      });
    });

    it('should default context to "tech-audit" when not provided', async () => {
      vi.mocked(fetch).mockResolvedValue({ ok: true } as Response);

      await createCommitStatus({
        owner: 'owner',
        repo: 'repo',
        sha: 'abc123',
        token: 'test-token',
        state: 'failure',
        description: 'Below threshold',
      });

      const body = parseRequestBody(fetch);
      expect(body['context']).toBe('tech-audit');
    });

    it('should include target_url when provided', async () => {
      vi.mocked(fetch).mockResolvedValue({ ok: true } as Response);

      await createCommitStatus({
        owner: 'owner',
        repo: 'repo',
        sha: 'abc123',
        token: 'test-token',
        state: 'success',
        description: 'Score: 90/100',
        targetUrl: 'https://example.com/report',
      });

      const body = parseRequestBody(fetch);
      expect(body['target_url']).toBe('https://example.com/report');
    });

    it('should throw on API error', async () => {
      vi.mocked(fetch).mockResolvedValue({
        ok: false,
        status: 422,
        statusText: 'Unprocessable Entity',
        text: vi.fn().mockResolvedValue('{"message":"Invalid state"}'),
      } as unknown as Response);

      await expect(
        createCommitStatus({
          owner: 'owner',
          repo: 'repo',
          sha: 'abc123',
          token: 'test-token',
          state: 'success',
          description: 'Score: 90/100',
        }),
      ).rejects.toThrow('GitHub API error setting commit status: 422 Unprocessable Entity');
    });
  });

  describe('detectRepoFromGitRemote', () => {
    it('should detect owner/repo from an HTTPS remote URL', () => {
      mockExecFileSync.mockReturnValue('https://github.com/my-owner/my-repo.git\n');

      const result = detectRepoFromGitRemote('/some/path');

      expect(result).toEqual({ owner: 'my-owner', repo: 'my-repo' });
      expect(mockExecFileSync).toHaveBeenCalledWith(
        'git',
        ['config', '--get', 'remote.origin.url'],
        expect.objectContaining({ cwd: '/some/path' }),
      );
    });

    it('should detect owner/repo from an SSH remote URL', () => {
      mockExecFileSync.mockReturnValue('git@github.com:my-owner/my-repo.git\n');

      const result = detectRepoFromGitRemote('/some/path');

      expect(result).toEqual({ owner: 'my-owner', repo: 'my-repo' });
    });

    it('should handle HTTPS URL without .git suffix', () => {
      mockExecFileSync.mockReturnValue('https://github.com/owner/repo\n');

      const result = detectRepoFromGitRemote('/some/path');

      expect(result).toEqual({ owner: 'owner', repo: 'repo' });
    });

    it('should throw when not in a git repository', () => {
      const originalGithubRepository = process.env['GITHUB_REPOSITORY'];
      delete process.env['GITHUB_REPOSITORY'];
      mockExecFileSync.mockImplementation(() => {
        throw new Error('fatal: not a git repository');
      });

      try {
        expect(() => detectRepoFromGitRemote('/some/path')).toThrow(
          'Could not detect GitHub repository from git remote',
        );
      } finally {
        if (originalGithubRepository === undefined) {
          delete process.env['GITHUB_REPOSITORY'];
        } else {
          process.env['GITHUB_REPOSITORY'] = originalGithubRepository;
        }
      }
    });

    it('should throw when remote does not point to GitHub and GITHUB_REPOSITORY is unset', () => {
      const originalGithubRepository = process.env['GITHUB_REPOSITORY'];
      delete process.env['GITHUB_REPOSITORY'];
      mockExecFileSync.mockReturnValue('https://gitlab.com/owner/repo.git\n');

      try {
        expect(() => detectRepoFromGitRemote('/some/path')).toThrow(
          'Git remote origin does not point to GitHub',
        );
      } finally {
        if (originalGithubRepository === undefined) {
          delete process.env['GITHUB_REPOSITORY'];
        } else {
          process.env['GITHUB_REPOSITORY'] = originalGithubRepository;
        }
      }
    });

    describe('GITHUB_REPOSITORY fallback', () => {
      const originalGithubRepository = process.env['GITHUB_REPOSITORY'];

      afterEach(() => {
        if (originalGithubRepository === undefined) {
          delete process.env['GITHUB_REPOSITORY'];
        } else {
          process.env['GITHUB_REPOSITORY'] = originalGithubRepository;
        }
      });

      it('should fall back to GITHUB_REPOSITORY when the git remote lookup fails', () => {
        mockExecFileSync.mockImplementation(() => {
          throw new Error('fatal: not a git repository');
        });
        process.env['GITHUB_REPOSITORY'] = 'env-owner/env-repo';

        const result = detectRepoFromGitRemote('/some/path');

        expect(result).toEqual({ owner: 'env-owner', repo: 'env-repo' });
      });

      it('should fall back to GITHUB_REPOSITORY when the remote does not point to GitHub', () => {
        mockExecFileSync.mockReturnValue('https://gitlab.com/owner/repo.git\n');
        process.env['GITHUB_REPOSITORY'] = 'env-owner/env-repo';

        const result = detectRepoFromGitRemote('/some/path');

        expect(result).toEqual({ owner: 'env-owner', repo: 'env-repo' });
      });

      it('should prefer the git remote over GITHUB_REPOSITORY when both resolve', () => {
        mockExecFileSync.mockReturnValue('https://github.com/remote-owner/remote-repo.git\n');
        process.env['GITHUB_REPOSITORY'] = 'env-owner/env-repo';

        const result = detectRepoFromGitRemote('/some/path');

        expect(result).toEqual({ owner: 'remote-owner', repo: 'remote-repo' });
      });

      it('should throw when neither the git remote nor GITHUB_REPOSITORY resolve', () => {
        mockExecFileSync.mockImplementation(() => {
          throw new Error('fatal: not a git repository');
        });
        delete process.env['GITHUB_REPOSITORY'];

        expect(() => detectRepoFromGitRemote('/some/path')).toThrow(
          'Could not detect GitHub repository from git remote',
        );
      });
    });
  });

  describe('fetchPrBranchesWithGhCli', () => {
    it('should return base and head branch names from gh CLI output', () => {
      mockExecFileSync.mockReturnValue(
        JSON.stringify({ baseRefName: 'main', headRefName: 'feature/foo' }),
      );

      const result = fetchPrBranchesWithGhCli(123, 'owner', 'repo', '/some/path');

      expect(result).toEqual({ baseBranch: 'main', headBranch: 'feature/foo' });
      expect(mockExecFileSync).toHaveBeenCalledWith(
        'gh',
        [
          'pr',
          'view',
          '123',
          '--repo',
          'owner/repo',
          '--json',
          'baseRefName,headRefName,title,body',
        ],
        expect.objectContaining({ cwd: '/some/path' }),
      );
    });

    it('should include the PR title and description when gh returns them', () => {
      mockExecFileSync.mockReturnValue(
        JSON.stringify({
          baseRefName: 'main',
          headRefName: 'feature/foo',
          title: 'Add login form',
          body: 'Implements OAuth login.',
        }),
      );

      const result = fetchPrBranchesWithGhCli(123, 'owner', 'repo', '/some/path');

      expect(result).toEqual({
        baseBranch: 'main',
        headBranch: 'feature/foo',
        title: 'Add login form',
        description: 'Implements OAuth login.',
      });
    });

    it('should return undefined when gh CLI fails', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('gh not found');
      });

      const result = fetchPrBranchesWithGhCli(456, 'owner', 'repo', '/some/path');

      expect(result).toBeUndefined();
    });

    it('should return undefined when gh CLI returns invalid JSON', () => {
      mockExecFileSync.mockReturnValue('not valid json');

      const result = fetchPrBranchesWithGhCli(789, 'owner', 'repo', '/some/path');

      expect(result).toBeUndefined();
    });

    it('should return undefined when response is missing branch names', () => {
      mockExecFileSync.mockReturnValue(
        JSON.stringify({ baseRefName: '', headRefName: 'feature/bar' }),
      );

      const result = fetchPrBranchesWithGhCli(101, 'owner', 'repo', '/some/path');

      expect(result).toBeUndefined();
    });
  });

  describe('resolveGithubToken', () => {
    beforeEach(() => {
      delete process.env['GITHUB_TOKEN'];
    });

    afterEach(() => {
      delete process.env['GITHUB_TOKEN'];
    });

    it('should prefer the explicit token', () => {
      process.env['GITHUB_TOKEN'] = 'env-token';

      expect(resolveGithubToken('flag-token')).toBe('flag-token');
      expect(mockExecFileSync).not.toHaveBeenCalled();
    });

    it('should fall back to the GITHUB_TOKEN environment variable', () => {
      process.env['GITHUB_TOKEN'] = 'env-token';

      expect(resolveGithubToken()).toBe('env-token');
      expect(mockExecFileSync).not.toHaveBeenCalled();
    });

    it('should fall back to the gh CLI when flag and env are missing', () => {
      mockExecFileSync.mockReturnValue('gh-token\n');

      expect(resolveGithubToken()).toBe('gh-token');
      expect(mockExecFileSync).toHaveBeenCalledWith('gh', ['auth', 'token'], {
        encoding: 'utf8',
      });
    });

    it('should return undefined when no token source is available', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('gh: command not found');
      });

      expect(resolveGithubToken()).toBeUndefined();
    });
  });
});

describe('buildGithubGitAuthHeader', () => {
  it('builds Basic auth with x-access-token, which GitHub git over HTTPS accepts', () => {
    const header = buildGithubGitAuthHeader(' ghs_token ');

    expect(header).toBe(`Basic ${Buffer.from('x-access-token:ghs_token').toString('base64')}`);
  });
});
