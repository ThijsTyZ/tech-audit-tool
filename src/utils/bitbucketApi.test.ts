import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildBitbucketGitAuthHeader,
  createBitbucketComment,
  createBitbucketCommitStatus,
  detectBitbucketRepoFromGitRemote,
  fetchBitbucketPrComments,
  fetchBitbucketPrDiffLines,
  fetchBitbucketPullRequestInfo,
  parseBitbucketDiffToValidLines,
  parseBitbucketPrUrl,
  parseBitbucketRepoContextFromRemote,
  resolveBitbucketToken,
} from './bitbucketApi';

const { mockExecFileSync } = vi.hoisted(() => ({
  mockExecFileSync: vi.fn(),
}));

vi.mock('node:child_process', () => ({
  execFileSync: mockExecFileSync,
}));

describe('bitbucketApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['BITBUCKET_TOKEN'];
    delete process.env['BITBUCKET_EMAIL'];
    delete process.env['BITBUCKET_API_TOKEN'];
    delete process.env['BITBUCKET_WORKSPACE'];
    delete process.env['BITBUCKET_REPO_SLUG'];
  });

  describe('parseBitbucketPrUrl', () => {
    it('parses a standard bitbucket.org PR URL', () => {
      const result = parseBitbucketPrUrl(
        'https://bitbucket.org/my-workspace/my-repo/pull-requests/42',
      );
      expect(result).toEqual({
        workspace: 'my-workspace',
        repoSlug: 'my-repo',
        prId: 42,
      });
    });

    it('throws on a non-Bitbucket URL', () => {
      expect(() => parseBitbucketPrUrl('https://github.com/owner/repo/pull/1')).toThrow(
        /Invalid Bitbucket PR URL/,
      );
    });

    it('throws on a malformed Bitbucket URL', () => {
      expect(() => parseBitbucketPrUrl('https://bitbucket.org/workspace/repo')).toThrow(
        /Invalid Bitbucket PR URL/,
      );
    });
  });

  describe('parseBitbucketRepoContextFromRemote', () => {
    it('parses an HTTPS Bitbucket remote', () => {
      const remote = 'https://bitbucket.org/my-workspace/my-repo.git';
      expect(parseBitbucketRepoContextFromRemote(remote)).toEqual({
        workspace: 'my-workspace',
        repoSlug: 'my-repo',
      });
    });

    it('parses an HTTPS Bitbucket remote with a leading username', () => {
      const remote = 'https://someuser@bitbucket.org/my-workspace/my-repo.git';
      expect(parseBitbucketRepoContextFromRemote(remote)).toEqual({
        workspace: 'my-workspace',
        repoSlug: 'my-repo',
      });
    });

    it('parses an SCP-style SSH Bitbucket remote', () => {
      const remote = 'git@bitbucket.org:my-workspace/my-repo.git';
      expect(parseBitbucketRepoContextFromRemote(remote)).toEqual({
        workspace: 'my-workspace',
        repoSlug: 'my-repo',
      });
    });

    it('parses an explicit ssh:// Bitbucket remote', () => {
      const remote = 'ssh://git@bitbucket.org/my-workspace/my-repo.git';
      expect(parseBitbucketRepoContextFromRemote(remote)).toEqual({
        workspace: 'my-workspace',
        repoSlug: 'my-repo',
      });
    });

    it('returns undefined for a non-Bitbucket remote', () => {
      expect(
        parseBitbucketRepoContextFromRemote('https://gitlab.com/group/project.git'),
      ).toBeUndefined();
    });
  });

  describe('detectBitbucketRepoFromGitRemote', () => {
    it('detects repo from git remote url', () => {
      mockExecFileSync.mockReturnValue('https://bitbucket.org/my-workspace/my-repo.git\n');
      const context = detectBitbucketRepoFromGitRemote('/path/to/repo');
      expect(context).toEqual({
        workspace: 'my-workspace',
        repoSlug: 'my-repo',
      });
    });

    it('falls back to Bitbucket Pipelines environment variables', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('Not a git repo');
      });
      process.env['BITBUCKET_WORKSPACE'] = 'ci-workspace';
      process.env['BITBUCKET_REPO_SLUG'] = 'ci-repo';

      const context = detectBitbucketRepoFromGitRemote('/some/path');
      expect(context).toEqual({
        workspace: 'ci-workspace',
        repoSlug: 'ci-repo',
      });
    });

    it('throws when neither git remote nor env vars are available', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('Not a git repo');
      });
      expect(() => detectBitbucketRepoFromGitRemote('/some/path')).toThrow(
        /Could not detect Bitbucket repository/,
      );
    });
  });

  describe('resolveBitbucketToken', () => {
    it('returns explicit token as bearer', () => {
      expect(resolveBitbucketToken('explicit-token')).toEqual({
        kind: 'bearer',
        token: 'explicit-token',
      });
    });

    it('returns BITBUCKET_TOKEN as bearer when set', () => {
      process.env['BITBUCKET_TOKEN'] = 'env-token';
      expect(resolveBitbucketToken()).toEqual({ kind: 'bearer', token: 'env-token' });
    });

    it('returns BITBUCKET_EMAIL + BITBUCKET_API_TOKEN as basic auth', () => {
      process.env['BITBUCKET_EMAIL'] = 'my-user@example.com';
      process.env['BITBUCKET_API_TOKEN'] = 'my-api-token';
      expect(resolveBitbucketToken()).toEqual({
        kind: 'basic',
        username: 'my-user@example.com',
        // eslint-disable-next-line sonarjs/no-hardcoded-passwords -- fake test credential
        password: 'my-api-token',
      });
    });

    it('prefers explicit/env token over basic auth env vars', () => {
      process.env['BITBUCKET_EMAIL'] = 'my-user@example.com';
      process.env['BITBUCKET_API_TOKEN'] = 'my-api-token';
      expect(resolveBitbucketToken('explicit-token')).toEqual({
        kind: 'bearer',
        token: 'explicit-token',
      });
    });

    it('returns undefined when no credentials are available', () => {
      expect(resolveBitbucketToken()).toBeUndefined();
    });
  });

  describe('buildBitbucketGitAuthHeader', () => {
    it('formats a bearer token as Basic base64(x-token-auth:token)', () => {
      const expectedBase64 = Buffer.from('x-token-auth:my-token').toString('base64');
      expect(buildBitbucketGitAuthHeader({ kind: 'bearer', token: 'my-token' })).toBe(
        `Basic ${expectedBase64}`,
      );
    });

    it('formats basic auth as Basic base64(username:password)', () => {
      const expectedBase64 = Buffer.from('my-user:my-pass').toString('base64');
      expect(
        buildBitbucketGitAuthHeader({ kind: 'basic', username: 'my-user', password: 'my-pass' }),
      ).toBe(`Basic ${expectedBase64}`);
    });
  });

  describe('fetchBitbucketPullRequestInfo', () => {
    it('fetches PR metadata via REST API', async () => {
      const mockResponse = {
        id: 42,
        title: 'Feature PR',
        description: 'PR description',
        source: {
          branch: { name: 'feature/login' },
          commit: { hash: 'headsha123' },
          repository: { full_name: 'my-workspace/my-repo' },
        },
        destination: {
          branch: { name: 'main' },
          repository: { full_name: 'my-workspace/my-repo' },
        },
        links: { html: { href: 'https://bitbucket.org/my-workspace/my-repo/pull-requests/42' } },
      };

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: vi.fn().mockResolvedValue(mockResponse),
        }),
      );

      const result = await fetchBitbucketPullRequestInfo('my-workspace', 'my-repo', 42, {
        kind: 'bearer',
        token: 'test-token',
      });

      expect(result).toEqual({
        id: 42,
        title: 'Feature PR',
        description: 'PR description',
        baseBranch: 'main',
        headBranch: 'feature/login',
        headSha: 'headsha123',
        workspace: 'my-workspace',
        repoSlug: 'my-repo',
        webUrl: 'https://bitbucket.org/my-workspace/my-repo/pull-requests/42',
        cloneUrl: 'https://bitbucket.org/my-workspace/my-repo.git',
        isFromFork: false,
      });
    });

    it('detects a fork by differing repository full names, and resolves the fork clone URL', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: vi.fn().mockResolvedValue({
            id: 1,
            title: 'PR',
            source: {
              branch: { name: 'feature' },
              commit: { hash: 'h' },
              repository: {
                full_name: 'other-workspace/my-repo',
                links: {
                  clone: [
                    { name: 'https', href: 'https://bitbucket.org/other-workspace/my-repo.git' },
                    { name: 'ssh', href: 'git@bitbucket.org:other-workspace/my-repo.git' },
                  ],
                },
              },
            },
            destination: {
              branch: { name: 'main' },
              repository: { full_name: 'my-workspace/my-repo' },
            },
          }),
        }),
      );

      const result = await fetchBitbucketPullRequestInfo('my-workspace', 'my-repo', 1, {
        kind: 'bearer',
        token: 'token',
      });

      expect(result.isFromFork).toBe(true);
      expect(result.forkCloneUrl).toBe('https://bitbucket.org/other-workspace/my-repo.git');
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
        fetchBitbucketPullRequestInfo('my-workspace', 'my-repo', 999, {
          kind: 'bearer',
          token: 'token',
        }),
      ).rejects.toThrow(/Bitbucket API error: 404 Not Found/);
    });
  });

  describe('parseBitbucketDiffToValidLines', () => {
    it('parses a unified diff into per-file valid line sets', () => {
      const diff = [
        'diff --git a/src/index.ts b/src/index.ts',
        '--- a/src/index.ts',
        '+++ b/src/index.ts',
        '@@ -1,2 +1,3 @@',
        ' line1',
        '+line2',
        ' line3',
      ].join('\n');

      const result = parseBitbucketDiffToValidLines(diff);
      expect(result.get('src/index.ts')).toEqual(new Set([1, 2, 3]));
    });
  });

  describe('fetchBitbucketPrDiffLines', () => {
    it('fetches and parses the PR diff', async () => {
      const diffText = ['+++ b/src/app.ts', '@@ -1,10 +14,3 @@', ' line 14', '+line 15'].join('\n');

      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        text: vi.fn().mockResolvedValue(diffText),
      });
      vi.stubGlobal('fetch', fetchMock);

      const result = await fetchBitbucketPrDiffLines('my-workspace', 'my-repo', 42, {
        kind: 'bearer',
        token: 'token',
      });

      expect(result.get('src/app.ts')).toEqual(new Set([14, 15]));
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.bitbucket.org/2.0/repositories/my-workspace/my-repo/pullrequests/42/diff',
        expect.objectContaining({
          headers: expect.objectContaining({ Accept: 'text/plain' }) as unknown,
        }),
      );
    });

    it('returns an empty map when the API call fails', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: false, status: 500, statusText: 'Error' }),
      );

      const result = await fetchBitbucketPrDiffLines('my-workspace', 'my-repo', 42, {
        kind: 'bearer',
        token: 'token',
      });

      expect(result.size).toBe(0);
    });
  });

  describe('fetchBitbucketPrComments', () => {
    it('fetches comments across pages by following `next`', async () => {
      const page1 = {
        values: Array.from({ length: 100 }, (_unused, index) => ({
          id: index,
          content: { raw: 'note' },
        })),
        next: 'https://api.bitbucket.org/2.0/repositories/my-workspace/my-repo/pullrequests/42/comments?page=2',
      };
      const page2 = { values: [{ id: 100, content: { raw: 'last' } }] };

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue(page1) })
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue(page2) });

      vi.stubGlobal('fetch', fetchMock);

      const comments = await fetchBitbucketPrComments('my-workspace', 'my-repo', 42, {
        kind: 'bearer',
        token: 'token',
      });

      expect(comments).toHaveLength(101);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('filters out deleted comments', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: vi.fn().mockResolvedValue({
            values: [
              { id: 1, content: { raw: 'kept' } },
              { id: 2, content: { raw: 'removed' }, deleted: true },
            ],
          }),
        }),
      );

      const comments = await fetchBitbucketPrComments('my-workspace', 'my-repo', 42, {
        kind: 'bearer',
        token: 'token',
      });

      expect(comments).toHaveLength(1);
      expect(comments[0]?.id).toBe(1);
    });

    it('throws when the API call fails', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 403,
          statusText: 'Forbidden',
          text: vi.fn().mockResolvedValue('no access'),
        }),
      );

      await expect(
        fetchBitbucketPrComments('my-workspace', 'my-repo', 42, { kind: 'bearer', token: 'token' }),
      ).rejects.toThrow(/Bitbucket API error fetching comments/);
    });
  });

  describe('createBitbucketComment', () => {
    it('creates an inline comment with path and line', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ id: 1, content: { raw: 'New comment' } }),
      });
      vi.stubGlobal('fetch', fetchMock);

      const result = await createBitbucketComment(
        'my-workspace',
        'my-repo',
        42,
        { kind: 'bearer', token: 'token' },
        'New comment',
        { path: 'src/file.ts', line: 10 },
      );

      expect(result.id).toBe(1);
      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.bitbucket.org/2.0/repositories/my-workspace/my-repo/pullrequests/42/comments',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            content: { raw: 'New comment' },
            inline: { path: 'src/file.ts', to: 10 },
          }),
        }),
      );
    });

    it('creates a general comment without an inline object', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ id: 2 }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await createBitbucketComment(
        'my-workspace',
        'my-repo',
        42,
        { kind: 'bearer', token: 'token' },
        'General comment',
      );

      expect(fetchMock).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify({ content: { raw: 'General comment' } }),
        }),
      );
    });

    it('throws error when the API call fails', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 400,
          statusText: 'Bad Request',
          text: vi.fn().mockResolvedValue('invalid'),
        }),
      );

      await expect(
        createBitbucketComment(
          'my-workspace',
          'my-repo',
          42,
          { kind: 'bearer', token: 'token' },
          'body',
        ),
      ).rejects.toThrow(/Bitbucket API error creating comment/);
    });
  });

  describe('createBitbucketCommitStatus', () => {
    it('posts a build status', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({}) });
      vi.stubGlobal('fetch', fetchMock);

      await createBitbucketCommitStatus({
        workspace: 'my-workspace',
        repoSlug: 'my-repo',
        sha: 'abc123',
        token: { kind: 'bearer', token: 'token' },
        state: 'SUCCESSFUL',
        description: 'Score: 90/100',
      });

      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.bitbucket.org/2.0/repositories/my-workspace/my-repo/commit/abc123/statuses/build',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            state: 'SUCCESSFUL',
            key: 'tech-audit',
            name: 'tech-audit',
            description: 'Score: 90/100',
          }),
        }),
      );
    });

    it('throws error when the API call fails', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 500,
          statusText: 'Server Error',
          text: vi.fn().mockResolvedValue('boom'),
        }),
      );

      await expect(
        createBitbucketCommitStatus({
          workspace: 'my-workspace',
          repoSlug: 'my-repo',
          sha: 'abc123',
          token: { kind: 'bearer', token: 'token' },
          state: 'FAILED',
          description: 'failed',
        }),
      ).rejects.toThrow(/Bitbucket API error setting commit status/);
    });
  });
});
