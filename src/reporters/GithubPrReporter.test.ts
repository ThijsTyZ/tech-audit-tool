import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AuditResult } from '../types';
import { githubPrReporter } from './GithubPrReporter';

const { mockExecAsync } = vi.hoisted(() => ({
  mockExecAsync: vi.fn<() => Promise<{ stdout: string; stderr: string }>>(),
}));

vi.mock('node:child_process', () => {
  const customPromisifySymbol = Symbol.for('nodejs.util.promisify.custom');
  const execMock = vi.fn();
  (execMock as unknown as Record<symbol, unknown>)[customPromisifySymbol] = mockExecAsync;
  return { exec: execMock };
});

vi.mock('../core/ReportGenerator', () => ({
  reportGenerator: {
    generateMarkdown: vi.fn().mockReturnValue('# Mock Report'),
  },
}));

const mockAuditResult: AuditResult = {
  projectName: 'test-project',
  timestamp: '2024-01-01T00:00:00.000Z',
  overallScore: 85,
  isPullRequestMode: false,
  aspects: [],
};

describe('GithubPrReporter', () => {
  const mockToken = 'test-token-123';
  const mockPrNumber = '42';

  beforeEach(() => {
    vi.clearAllMocks();
    mockExecAsync.mockRejectedValue(new Error('git not found'));
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: vi.fn<() => Promise<string>>().mockResolvedValue(''),
      } as unknown as Response),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['GITHUB_REPOSITORY'];
  });

  describe('postComment', () => {
    describe('URL parsing from git remote', () => {
      it('should parse HTTPS GitHub URL with .git suffix', async () => {
        mockExecAsync.mockResolvedValue({
          stdout: 'https://github.com/owner/repo.git\n',
          stderr: '',
        });

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        expect(fetch).toHaveBeenCalledWith(
          'https://api.github.com/repos/owner/repo/issues/42/comments',
          expect.any(Object),
        );
      });

      it('should parse SSH GitHub URL', async () => {
        mockExecAsync.mockResolvedValue({
          stdout: 'git@github.com:owner/repo.git\n',
          stderr: '',
        });

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        expect(fetch).toHaveBeenCalledWith(
          'https://api.github.com/repos/owner/repo/issues/42/comments',
          expect.any(Object),
        );
      });

      it('should parse HTTPS URL without .git suffix', async () => {
        mockExecAsync.mockResolvedValue({
          stdout: 'https://github.com/owner/repo\n',
          stderr: '',
        });

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        expect(fetch).toHaveBeenCalledWith(
          'https://api.github.com/repos/owner/repo/issues/42/comments',
          expect.any(Object),
        );
      });

      it('should pass projectRoot as cwd to git command', async () => {
        const projectRoot = '/path/to/project';
        mockExecAsync.mockResolvedValue({
          stdout: 'https://github.com/owner/repo.git\n',
          stderr: '',
        });

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber, projectRoot);

        expect(mockExecAsync).toHaveBeenCalledWith('git config --get remote.origin.url', {
          cwd: projectRoot,
        });
      });

      it('should pass undefined cwd to git command when projectRoot is not provided', async () => {
        mockExecAsync.mockResolvedValue({
          stdout: 'https://github.com/owner/repo.git\n',
          stderr: '',
        });

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        expect(mockExecAsync).toHaveBeenCalledWith('git config --get remote.origin.url', {
          cwd: undefined,
        });
      });
    });

    describe('GITHUB_REPOSITORY fallback', () => {
      it('should use GITHUB_REPOSITORY when git command fails', async () => {
        process.env['GITHUB_REPOSITORY'] = 'owner/repo';

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        expect(fetch).toHaveBeenCalledWith(
          'https://api.github.com/repos/owner/repo/issues/42/comments',
          expect.any(Object),
        );
      });

      it('should use GITHUB_REPOSITORY when git remote URL does not match GitHub pattern', async () => {
        mockExecAsync.mockResolvedValue({
          stdout: 'https://bitbucket.org/owner/repo.git\n',
          stderr: '',
        });
        process.env['GITHUB_REPOSITORY'] = 'owner/repo';

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        expect(fetch).toHaveBeenCalledWith(
          'https://api.github.com/repos/owner/repo/issues/42/comments',
          expect.any(Object),
        );
      });
    });

    describe('error handling', () => {
      it('should throw when neither git nor GITHUB_REPOSITORY provides owner/repo', async () => {
        await expect(
          githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber),
        ).rejects.toThrow(
          'Could not determine GitHub owner/repo from git remote or GITHUB_REPOSITORY.',
        );
      });

      it('should throw when GITHUB_REPOSITORY has invalid format', async () => {
        process.env['GITHUB_REPOSITORY'] = 'invalid-format';

        await expect(
          githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber),
        ).rejects.toThrow(
          'Could not determine GitHub owner/repo from git remote or GITHUB_REPOSITORY.',
        );
      });

      it('should throw with error message when API returns non-ok response', async () => {
        process.env['GITHUB_REPOSITORY'] = 'owner/repo';
        vi.stubGlobal(
          'fetch',
          vi.fn().mockResolvedValue({
            ok: false,
            status: 403,
            statusText: 'Forbidden',
            text: vi.fn<() => Promise<string>>().mockResolvedValue('Access denied'),
          } as unknown as Response),
        );

        await expect(
          githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber),
        ).rejects.toThrow('Failed to post PR comment: 403 Forbidden - Access denied');
      });
    });

    describe('API request format', () => {
      it('should send request with correct authorization header', async () => {
        process.env['GITHUB_REPOSITORY'] = 'owner/repo';

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        const [, requestOptions] = vi.mocked(fetch).mock.calls[0] ?? [];
        expect(requestOptions?.headers).toEqual(
          expect.objectContaining({ Authorization: `token ${mockToken}` }),
        );
      });

      it('should use POST method for API request', async () => {
        process.env['GITHUB_REPOSITORY'] = 'owner/repo';

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        expect(fetch).toHaveBeenCalledWith(
          expect.any(String),
          expect.objectContaining({
            method: 'POST',
          }),
        );
      });

      it('should wrap report in details tag with project name', async () => {
        process.env['GITHUB_REPOSITORY'] = 'owner/repo';

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        const [, requestOptions] = vi.mocked(fetch).mock.calls[0] ?? [];
        const requestBody = JSON.parse((requestOptions?.body ?? '') as string) as {
          body: string;
        };

        expect(requestBody.body).toContain('test-project');
        expect(requestBody.body).toContain('<details>');
        expect(requestBody.body).toContain('</details>');
        expect(requestBody.body).toContain('# Mock Report');
      });

      it('should HTML-escape special characters in project name', async () => {
        process.env['GITHUB_REPOSITORY'] = 'owner/repo';
        const maliciousResult: AuditResult = {
          ...mockAuditResult,
          projectName: '<script>alert("xss")</script>',
        };

        await githubPrReporter.postComment(maliciousResult, mockToken, mockPrNumber);

        const [, requestOptions] = vi.mocked(fetch).mock.calls[0] ?? [];
        const requestBody = JSON.parse((requestOptions?.body ?? '') as string) as {
          body: string;
        };

        expect(requestBody.body).toContain('&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;');
        expect(requestBody.body).not.toContain('<script>');
      });
    });
  });
});
