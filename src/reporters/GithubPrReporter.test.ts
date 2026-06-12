import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AuditIssue, type AuditResult, type FixSuggestion } from '../types';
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

  describe('getPullRequestUrl', () => {
    it('should build the PR URL from the git remote', async () => {
      mockExecAsync.mockResolvedValue({
        stdout: 'https://github.com/owner/repo.git\n',
        stderr: '',
      });

      const url = await githubPrReporter.getPullRequestUrl('42');

      expect(url).toBe('https://github.com/owner/repo/pull/42');
    });

    it('should fall back to GITHUB_REPOSITORY when git fails', async () => {
      process.env['GITHUB_REPOSITORY'] = 'owner/repo';

      const url = await githubPrReporter.getPullRequestUrl('7');

      expect(url).toBe('https://github.com/owner/repo/pull/7');
    });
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

  describe('postInlineComments', () => {
    const commitSha = 'abc123def456';
    const diffPatch =
      '@@ -1,2 +1,6 @@\n line one\n+line two\n+line three\n+line four\n+line five\n+line six';

    const inDiffIssue: AuditIssue = {
      severity: 'high',
      message: 'Avoid using any',
      filePath: 'src/app.ts',
      line: 3,
      details: 'Using any disables type checking.',
      recommendation: 'Use a concrete type or unknown.',
      codeContext: {
        lines: [
          { lineNumber: 2, content: 'line two', isIssueLine: false },
          { lineNumber: 3, content: 'line three', isIssueLine: true },
          { lineNumber: 4, content: 'line four', isIssueLine: false },
        ],
      },
    };

    const outOfDiffIssue: AuditIssue = {
      severity: 'medium',
      message: 'strict mode disabled',
      filePath: 'tsconfig.json',
      line: 99,
      details: 'Strict mode is recommended.',
      recommendation: 'Set "strict": true.',
    };

    function stubGithubApi(): () => { body?: string; comments?: Array<{ body: string }> } {
      let reviewRequestBody: { body?: string; comments?: Array<{ body: string }> } | undefined;

      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string, options?: RequestInit) => {
          if (url.endsWith('/pulls/42/files')) {
            return {
              ok: true,
              json: async () => [{ filename: 'src/app.ts', patch: diffPatch }],
            } as unknown as Response;
          }
          if (url.endsWith('/pulls/42')) {
            return {
              ok: true,
              json: async () => ({ head: { sha: commitSha } }),
            } as unknown as Response;
          }
          if (url.endsWith('/pulls/42/reviews')) {
            reviewRequestBody = JSON.parse((options?.body ?? '{}') as string) as {
              body?: string;
              comments?: Array<{ body: string }>;
            };
            return { ok: true, text: async () => '' } as unknown as Response;
          }
          return { ok: true, text: async () => '' } as unknown as Response;
        }),
      );

      return () => reviewRequestBody ?? {};
    }

    beforeEach(() => {
      process.env['GITHUB_REPOSITORY'] = 'owner/repo';
    });

    it('should include location, recommendation, code context and permalink in inline comment bodies', async () => {
      const getReviewBody = stubGithubApi();

      await githubPrReporter.postInlineComments(mockAuditResult, mockToken, '42', undefined, [
        inDiffIssue,
      ]);

      const commentBody = getReviewBody().comments?.[0]?.body ?? '';
      expect(commentBody).toContain('🟠 **[HIGH]** Avoid using any — `src/app.ts:3`');
      expect(commentBody).toContain('**Details:** Using any disables type checking.');
      expect(commentBody).toContain('> 💡 **Recommendation:** Use a concrete type or unknown.');
      expect(commentBody).toContain('```typescript\nline two\nline three\nline four\n```');
      expect(commentBody).toContain(
        `https://github.com/owner/repo/blob/${commitSha}/src/app.ts#L3`,
      );
    });

    it('should render out-of-diff issues as rich summary sections with a permalink', async () => {
      const getReviewBody = stubGithubApi();

      await githubPrReporter.postInlineComments(mockAuditResult, mockToken, '42', undefined, [
        inDiffIssue,
        outOfDiffIssue,
      ]);

      const fallbackBody = getReviewBody().body ?? '';
      expect(fallbackBody).toContain('### 🟡 [MEDIUM] strict mode disabled');
      expect(fallbackBody).toContain('📍 `tsconfig.json:99`');
      expect(fallbackBody).toContain(
        `https://github.com/owner/repo/blob/${commitSha}/tsconfig.json#L99`,
      );
      expect(fallbackBody).toContain('**Details:** Strict mode is recommended.');
      expect(fallbackBody).toContain('> 💡 **Recommendation:** Set "strict": true.');
    });

    it('should embed a GitHub suggestion block when the fix exactly matches the issue line', async () => {
      const getReviewBody = stubGithubApi();
      const fix: FixSuggestion = {
        filePath: 'src/app.ts',
        issue: inDiffIssue,
        originalCode: 'line three',
        suggestedCode: 'line three fixed',
        explanation: 'Replace with the fixed line.',
      };

      await githubPrReporter.postInlineComments(
        mockAuditResult,
        mockToken,
        '42',
        undefined,
        [inDiffIssue],
        new Map([[inDiffIssue, fix]]),
      );

      const commentBody = getReviewBody().comments?.[0]?.body ?? '';
      expect(commentBody).toContain('💡 **Suggested fix:** Replace with the fixed line.');
      expect(commentBody).toContain('```suggestion\nline three fixed\n```');
    });

    it('should fall back to before/after blocks when the fix does not match the issue line exactly', async () => {
      const getReviewBody = stubGithubApi();
      const fix: FixSuggestion = {
        filePath: 'src/app.ts',
        issue: inDiffIssue,
        originalCode: 'something else entirely',
        suggestedCode: 'a better implementation',
        explanation: 'Restructure the code.',
      };

      await githubPrReporter.postInlineComments(
        mockAuditResult,
        mockToken,
        '42',
        undefined,
        [inDiffIssue],
        new Map([[inDiffIssue, fix]]),
      );

      const commentBody = getReviewBody().comments?.[0]?.body ?? '';
      expect(commentBody).not.toContain('```suggestion');
      expect(commentBody).toContain('**Before:**');
      expect(commentBody).toContain('**After:**');
      expect(commentBody).toContain('a better implementation');
    });
  });
});
