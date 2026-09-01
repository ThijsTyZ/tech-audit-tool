import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  buildGitlabGitAuthHeader,
  createGitlabCommitStatus,
  createGitlabMrDiscussion,
  detectGitlabRepoFromGitRemote,
  fetchGitlabMrBranchesWithGlabCli,
  fetchGitlabMrChanges,
  fetchGitlabMrDiscussions,
  fetchGitlabMergeRequestInfo,
  normalizeGitlabHost,
  parseGitlabMrUrl,
  parseGitlabRepoContextFromRemote,
  resolveGitlabToken,
} from './gitlabApi';

const { mockExecFileSync } = vi.hoisted(() => ({
  mockExecFileSync: vi.fn(),
}));

vi.mock('node:child_process', () => ({
  execFileSync: mockExecFileSync,
}));

describe('gitlabApi', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['GITLAB_TOKEN'];
    delete process.env['CI_JOB_TOKEN'];
    delete process.env['CI_SERVER_URL'];
    delete process.env['CI_PROJECT_PATH'];
  });

  describe('parseGitlabMrUrl', () => {
    it('parses a standard gitlab.com MR URL', () => {
      const result = parseGitlabMrUrl('https://gitlab.com/my-group/my-project/-/merge_requests/42');
      expect(result).toEqual({
        host: 'https://gitlab.com',
        projectPath: 'my-group/my-project',
        mrIid: 42,
      });
    });

    it('parses a nested subgroup MR URL', () => {
      const result = parseGitlabMrUrl(
        'https://gitlab.com/group/subgroup/project/-/merge_requests/7',
      );
      expect(result).toEqual({
        host: 'https://gitlab.com',
        projectPath: 'group/subgroup/project',
        mrIid: 7,
      });
    });

    it('parses a self-managed GitLab host', () => {
      const result = parseGitlabMrUrl(
        'https://gitlab.example.com/group/project/-/merge_requests/1',
      );
      expect(result.host).toBe('https://gitlab.example.com');
    });

    it('throws on a non-GitLab URL', () => {
      expect(() => parseGitlabMrUrl('https://github.com/owner/repo/pull/1')).toThrow(
        /Invalid GitLab MR URL/,
      );
    });

    it('throws on a malformed GitLab URL', () => {
      expect(() => parseGitlabMrUrl('https://gitlab.com/group/project')).toThrow(
        /Invalid GitLab MR URL/,
      );
    });

    it('preserves a plain-http scheme for a self-managed instance', () => {
      const result = parseGitlabMrUrl('http://gitlab.internal/group/project/-/merge_requests/5');
      expect(result.host).toBe('http://gitlab.internal');
    });
  });

  describe('normalizeGitlabHost', () => {
    it('prepends https:// to a bare host', () => {
      expect(normalizeGitlabHost('gitlab.example.com')).toBe('https://gitlab.example.com');
    });

    it('preserves full https URL and strips trailing slash', () => {
      expect(normalizeGitlabHost('https://gitlab.com/')).toBe('https://gitlab.com');
    });
  });

  describe('parseGitlabRepoContextFromRemote', () => {
    it('parses an HTTPS GitLab remote', () => {
      const remote = 'https://gitlab.com/my-group/my-project.git';
      expect(parseGitlabRepoContextFromRemote(remote)).toEqual({
        host: 'https://gitlab.com',
        projectPath: 'my-group/my-project',
      });
    });

    it('parses a nested subgroup HTTPS remote', () => {
      const remote = 'https://gitlab.com/group/subgroup/project.git';
      expect(parseGitlabRepoContextFromRemote(remote)).toEqual({
        host: 'https://gitlab.com',
        projectPath: 'group/subgroup/project',
      });
    });

    it('parses an SSH GitLab remote', () => {
      const remote = 'git@gitlab.com:my-group/my-project.git';
      expect(parseGitlabRepoContextFromRemote(remote)).toEqual({
        host: 'https://gitlab.com',
        projectPath: 'my-group/my-project',
      });
    });

    it('parses a self-managed SSH remote', () => {
      const remote = 'git@gitlab.example.com:group/project.git';
      expect(parseGitlabRepoContextFromRemote(remote)).toEqual({
        host: 'https://gitlab.example.com',
        projectPath: 'group/project',
      });
    });

    it('preserves a plain-http scheme for a self-managed HTTPS remote', () => {
      const remote = 'http://gitlab.internal/group/project.git';
      expect(parseGitlabRepoContextFromRemote(remote)).toEqual({
        host: 'http://gitlab.internal',
        projectPath: 'group/project',
      });
    });

    it('parses an explicit ssh:// remote with a custom port, discarding the port', () => {
      const remote = 'ssh://git@gitlab.example.com:2222/group/project.git';
      expect(parseGitlabRepoContextFromRemote(remote)).toEqual({
        host: 'https://gitlab.example.com',
        projectPath: 'group/project',
      });
    });

    it('parses an explicit ssh:// remote without a port', () => {
      const remote = 'ssh://git@gitlab.example.com/group/project.git';
      expect(parseGitlabRepoContextFromRemote(remote)).toEqual({
        host: 'https://gitlab.example.com',
        projectPath: 'group/project',
      });
    });

    it('parses a nested subgroup ssh:// remote with a custom port', () => {
      const remote = 'ssh://git@gitlab.example.com:2222/group/subgroup/project.git';
      expect(parseGitlabRepoContextFromRemote(remote)).toEqual({
        host: 'https://gitlab.example.com',
        projectPath: 'group/subgroup/project',
      });
    });
  });

  describe('detectGitlabRepoFromGitRemote', () => {
    it('detects repo from git remote url', () => {
      mockExecFileSync.mockReturnValue('https://gitlab.com/my-group/my-project.git\n');
      const context = detectGitlabRepoFromGitRemote('/path/to/repo');
      expect(context).toEqual({
        host: 'https://gitlab.com',
        projectPath: 'my-group/my-project',
      });
    });

    it('falls back to GitLab CI environment variables', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('Not a git repo');
      });
      process.env['CI_SERVER_URL'] = 'https://gitlab.com';
      process.env['CI_PROJECT_PATH'] = 'ci-group/ci-project';

      const context = detectGitlabRepoFromGitRemote('/some/path');
      expect(context).toEqual({
        host: 'https://gitlab.com',
        projectPath: 'ci-group/ci-project',
      });
    });

    it('throws when neither git remote nor env vars are available', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('Not a git repo');
      });
      expect(() => detectGitlabRepoFromGitRemote('/some/path')).toThrow(
        /Could not detect GitLab repository/,
      );
    });
  });

  describe('resolveGitlabToken', () => {
    it('returns explicit token as PRIVATE-TOKEN', () => {
      expect(resolveGitlabToken('explicit-token')).toEqual({
        token: 'explicit-token',
        headerName: 'PRIVATE-TOKEN',
      });
    });

    it('returns GITLAB_TOKEN as PRIVATE-TOKEN when set', () => {
      process.env['GITLAB_TOKEN'] = 'env-token';
      expect(resolveGitlabToken()).toEqual({ token: 'env-token', headerName: 'PRIVATE-TOKEN' });
    });

    it('returns CI_JOB_TOKEN as JOB-TOKEN when set', () => {
      process.env['CI_JOB_TOKEN'] = 'job-token';
      expect(resolveGitlabToken()).toEqual({ token: 'job-token', headerName: 'JOB-TOKEN' });
    });

    it('returns undefined when no token is available', () => {
      expect(resolveGitlabToken()).toBeUndefined();
    });
  });

  describe('buildGitlabGitAuthHeader', () => {
    it('formats a PRIVATE-TOKEN as Basic base64(oauth2:token)', () => {
      const expectedBase64 = Buffer.from('oauth2:my-token').toString('base64');
      expect(buildGitlabGitAuthHeader({ token: 'my-token', headerName: 'PRIVATE-TOKEN' })).toBe(
        `Basic ${expectedBase64}`,
      );
    });

    it('formats a JOB-TOKEN as Basic base64(gitlab-ci-token:token)', () => {
      const expectedBase64 = Buffer.from('gitlab-ci-token:job-token-value').toString('base64');
      expect(buildGitlabGitAuthHeader({ token: 'job-token-value', headerName: 'JOB-TOKEN' })).toBe(
        `Basic ${expectedBase64}`,
      );
    });
  });

  describe('fetchGitlabMergeRequestInfo', () => {
    it('fetches MR metadata via REST API', async () => {
      const mockResponse = {
        iid: 42,
        title: 'Feature MR',
        description: 'MR description',
        source_branch: 'feature/login',
        target_branch: 'main',
        web_url: 'https://gitlab.com/group/project/-/merge_requests/42',
        source_project_id: 1,
        target_project_id: 1,
        diff_refs: { base_sha: 'base', start_sha: 'start', head_sha: 'headsha123' },
      };

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: vi.fn().mockResolvedValue(mockResponse),
        }),
      );

      const result = await fetchGitlabMergeRequestInfo('https://gitlab.com', 'group/project', 42, {
        token: 'test-token',
        headerName: 'PRIVATE-TOKEN',
      });

      expect(result).toEqual({
        iid: 42,
        title: 'Feature MR',
        description: 'MR description',
        baseBranch: 'main',
        headBranch: 'feature/login',
        headSha: 'headsha123',
        host: 'https://gitlab.com',
        projectPath: 'group/project',
        webUrl: 'https://gitlab.com/group/project/-/merge_requests/42',
        cloneUrl: 'https://gitlab.com/group/project.git',
        isFromFork: false,
      });
    });

    it('detects a fork by differing project ids', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: vi.fn().mockResolvedValue({
            iid: 1,
            title: 'PR',
            source_branch: 'feature',
            target_branch: 'main',
            web_url: 'https://gitlab.com/group/project/-/merge_requests/1',
            source_project_id: 2,
            target_project_id: 1,
            diff_refs: { base_sha: 'b', start_sha: 's', head_sha: 'h' },
          }),
        }),
      );

      const result = await fetchGitlabMergeRequestInfo('https://gitlab.com', 'group/project', 1, {
        token: 'token',
        headerName: 'PRIVATE-TOKEN',
      });

      expect(result.isFromFork).toBe(true);
    });

    it('throws error when API call fails', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: false,
          status: 404,
          statusText: 'Not Found',
          text: vi.fn().mockResolvedValue('MR not found'),
        }),
      );

      await expect(
        fetchGitlabMergeRequestInfo('https://gitlab.com', 'group/project', 999, {
          token: 'token',
          headerName: 'PRIVATE-TOKEN',
        }),
      ).rejects.toThrow(/GitLab API error: 404 Not Found/);
    });
  });

  describe('fetchGitlabMrChanges', () => {
    it('parses per-file diffs into valid line sets', async () => {
      const mockResponse = {
        changes: [
          {
            old_path: 'src/index.ts',
            new_path: 'src/index.ts',
            diff: '@@ -1,2 +1,3 @@\n line1\n+line2\n line3',
          },
          {
            old_path: 'src/removed.ts',
            new_path: 'src/removed.ts',
            deleted_file: true,
          },
        ],
        diff_refs: { base_sha: 'base', start_sha: 'start', head_sha: 'head' },
      };

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: vi.fn().mockResolvedValue(mockResponse),
        }),
      );

      const result = await fetchGitlabMrChanges('https://gitlab.com', 'group/project', 42, {
        token: 'token',
        headerName: 'PRIVATE-TOKEN',
      });

      expect(result.diffLines.get('src/index.ts')).toEqual(new Set([1, 2, 3]));
      expect(result.diffLines.has('src/removed.ts')).toBe(false);
      expect(result.diffRefs).toEqual({ baseSha: 'base', startSha: 'start', headSha: 'head' });
    });

    it('returns an empty map when the API call fails', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({ ok: false, status: 500, statusText: 'Error' }),
      );

      const result = await fetchGitlabMrChanges('https://gitlab.com', 'group/project', 42, {
        token: 'token',
        headerName: 'PRIVATE-TOKEN',
      });

      expect(result.diffLines.size).toBe(0);
    });
  });

  describe('fetchGitlabMrDiscussions and createGitlabMrDiscussion', () => {
    it('fetches discussions across pages', async () => {
      const page1 = Array.from({ length: 100 }, (_unused, index) => ({
        id: `d${String(index)}`,
        notes: [{ id: index, body: 'note' }],
      }));
      const page2 = [{ id: 'd100', notes: [{ id: 100, body: 'last' }] }];

      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue(page1) })
        .mockResolvedValueOnce({ ok: true, json: vi.fn().mockResolvedValue(page2) });

      vi.stubGlobal('fetch', fetchMock);

      const discussions = await fetchGitlabMrDiscussions(
        'https://gitlab.com',
        'group/project',
        42,
        {
          token: 'token',
          headerName: 'PRIVATE-TOKEN',
        },
      );

      expect(discussions).toHaveLength(101);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    });

    it('creates a positioned discussion', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ id: 'd1', notes: [{ id: 1, body: 'New comment' }] }),
      });

      vi.stubGlobal('fetch', fetchMock);

      const result = await createGitlabMrDiscussion(
        'https://gitlab.com',
        'group/project',
        42,
        { token: 'token', headerName: 'PRIVATE-TOKEN' },
        'New comment',
        {
          base_sha: 'base',
          start_sha: 'start',
          head_sha: 'head',
          position_type: 'text',
          new_path: 'src/file.ts',
          new_line: 10,
        },
      );

      expect(result.id).toBe('d1');
      expect(fetchMock).toHaveBeenCalledWith(
        'https://gitlab.com/api/v4/projects/group%2Fproject/merge_requests/42/discussions',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('src/file.ts') as unknown as string,
        }),
      );
    });
  });

  describe('createGitlabCommitStatus', () => {
    it('posts a commit status', async () => {
      const fetchMock = vi
        .fn()
        .mockResolvedValue({ ok: true, json: vi.fn().mockResolvedValue({}) });
      vi.stubGlobal('fetch', fetchMock);

      await createGitlabCommitStatus({
        host: 'https://gitlab.com',
        projectPath: 'group/project',
        sha: 'abc123',
        token: { token: 'token', headerName: 'PRIVATE-TOKEN' },
        state: 'success',
        description: 'Score: 90/100',
      });

      expect(fetchMock).toHaveBeenCalledWith(
        'https://gitlab.com/api/v4/projects/group%2Fproject/statuses/abc123',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            state: 'success',
            name: 'tech-audit',
            description: 'Score: 90/100',
          }),
        }),
      );
    });
  });

  describe('fetchGitlabMrBranchesWithGlabCli', () => {
    it('parses branches from glab mr view JSON output', () => {
      mockExecFileSync.mockReturnValue(
        JSON.stringify({
          source_branch: 'feature/branch',
          target_branch: 'main',
          title: 'MR Title',
          description: 'MR Description',
        }),
      );

      const result = fetchGitlabMrBranchesWithGlabCli(42, '/cwd');

      expect(result).toEqual({
        headBranch: 'feature/branch',
        baseBranch: 'main',
        title: 'MR Title',
        description: 'MR Description',
      });
    });

    it('returns undefined when glab command fails', () => {
      mockExecFileSync.mockImplementation(() => {
        throw new Error('glab CLI failed');
      });

      expect(fetchGitlabMrBranchesWithGlabCli(42, '/cwd')).toBeUndefined();
    });
  });
});
