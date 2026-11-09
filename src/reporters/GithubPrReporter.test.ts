import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AspectId, type AuditIssue, type AuditResult, type FixSuggestion } from '../types';
import {
  buildFalsePositiveMarker,
  buildIssueMarker,
  collectFalsePositiveMarks,
  type FalsePositiveMark,
  githubPrReporter,
  resolveFalsePositiveMarks,
} from './GithubPrReporter';
import { formatSkippedAspectsCommentBody } from './pr/BasePrReporter';

const { mockExecAsync } = vi.hoisted(() => ({
  mockExecAsync: vi.fn<() => Promise<{ stdout: string; stderr: string }>>(),
}));

vi.mock('node:child_process', () => {
  const customPromisifySymbol = Symbol.for('nodejs.util.promisify.custom');
  const execMock = vi.fn();
  (execMock as unknown as Record<symbol, unknown>)[customPromisifySymbol] = mockExecAsync;
  return { exec: execMock };
});

const { mockGenerateMarkdown } = vi.hoisted(() => ({
  mockGenerateMarkdown: vi.fn().mockReturnValue('# Mock Report'),
}));

vi.mock('../core/ReportGenerator', () => ({
  reportGenerator: {
    generateMarkdown: mockGenerateMarkdown,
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

      it('should forward config to generateMarkdown so the report can include the quality budget section', async () => {
        mockExecAsync.mockResolvedValue({
          stdout: 'https://github.com/owner/repo.git\n',
          stderr: '',
        });
        const config = { gate: { budget: { overall: 20 } } };

        await githubPrReporter.postComment(
          mockAuditResult,
          mockToken,
          mockPrNumber,
          undefined,
          config,
        );

        expect(mockGenerateMarkdown).toHaveBeenCalledWith(mockAuditResult, config);
      });

      it('should call generateMarkdown with undefined config when none is provided', async () => {
        mockExecAsync.mockResolvedValue({
          stdout: 'https://github.com/owner/repo.git\n',
          stderr: '',
        });

        await githubPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

        expect(mockGenerateMarkdown).toHaveBeenCalledWith(mockAuditResult, undefined);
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

    interface FileLevelCommentRequest {
      readonly path: string;
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub API field name
      readonly subject_type?: string;
      readonly body: string;
    }

    interface CapturedRequests {
      readonly review: { body?: string; comments?: Array<{ body: string }> };
      readonly fileLevelComments: Array<FileLevelCommentRequest>;
      readonly reviewCallCount: number;
    }

    function stubGithubApi(
      existingCommentBodies: ReadonlyArray<string> = [],
      existingReviewBodies: ReadonlyArray<string | null> = [],
    ): () => CapturedRequests {
      let reviewRequestBody: { body?: string; comments?: Array<{ body: string }> } | undefined;
      let reviewCallCount = 0;
      const fileLevelComments: Array<FileLevelCommentRequest> = [];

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
          if (url.includes('/comments?per_page=')) {
            // Listing existing comments for dedupe
            return {
              ok: true,
              json: async () => existingCommentBodies.map((body) => ({ body })),
            } as unknown as Response;
          }
          if (url.includes('/reviews?per_page=')) {
            // Listing existing reviews for dedupe
            return {
              ok: true,
              json: async () => existingReviewBodies.map((body) => ({ body })),
            } as unknown as Response;
          }
          if (url.endsWith('/pulls/42/reviews')) {
            reviewCallCount += 1;
            reviewRequestBody = JSON.parse((options?.body ?? '{}') as string) as {
              body?: string;
              comments?: Array<{ body: string }>;
            };
            return { ok: true, text: async () => '' } as unknown as Response;
          }
          if (url.endsWith('/pulls/42/comments') && options?.method === 'POST') {
            fileLevelComments.push(
              JSON.parse((options.body ?? '{}') as string) as FileLevelCommentRequest,
            );
            return { ok: true, text: async () => '' } as unknown as Response;
          }
          return { ok: true, text: async () => '' } as unknown as Response;
        }),
      );

      return () => ({
        review: reviewRequestBody ?? {},
        fileLevelComments,
        reviewCallCount,
      });
    }

    beforeEach(() => {
      process.env['GITHUB_REPOSITORY'] = 'owner/repo';
    });

    it('should include location, recommendation, code context and permalink in inline comment bodies', async () => {
      const getRequests = stubGithubApi();

      await githubPrReporter.postInlineComments(mockAuditResult, mockToken, '42', undefined, [
        inDiffIssue,
      ]);

      const commentBody = getRequests().review.comments?.[0]?.body ?? '';
      expect(commentBody).toContain('🟠 **[HIGH]** Avoid using any — `src/app.ts:3`');
      expect(commentBody).toContain('**Details:** Using any disables type checking.');
      expect(commentBody).toContain('> 💡 **Recommendation:** Use a concrete type or unknown.');
      expect(commentBody).toContain('```typescript\nline two\nline three\nline four\n```');
      expect(commentBody).toContain(
        `https://github.com/owner/repo/blob/${commitSha}/src/app.ts#L3`,
      );
    });

    it('should render out-of-diff issues as rich summary sections with a permalink', async () => {
      const getRequests = stubGithubApi();

      await githubPrReporter.postInlineComments(mockAuditResult, mockToken, '42', undefined, [
        inDiffIssue,
        outOfDiffIssue,
      ]);

      const fallbackBody = getRequests().review.body ?? '';
      expect(fallbackBody).toContain('### 🟡 [MEDIUM] strict mode disabled');
      expect(fallbackBody).toContain('📍 `tsconfig.json:99`');
      expect(fallbackBody).toContain(
        `https://github.com/owner/repo/blob/${commitSha}/tsconfig.json#L99`,
      );
      expect(fallbackBody).toContain('**Details:** Strict mode is recommended.');
      expect(fallbackBody).toContain('> 💡 **Recommendation:** Set "strict": true.');
    });

    describe('skipped-aspects notice', () => {
      const resultWithSkippedAspects: AuditResult = {
        ...mockAuditResult,
        skippedAspects: [
          {
            aspectId: 'strict-eslint' as AspectId,
            aspectName: 'Strict ESLint Audit',
            reason: 'Docker is not installed',
          },
        ],
      };

      function postedIssueComments(): ReadonlyArray<string> {
        return vi
          .mocked(fetch)
          .mock.calls.filter(
            ([url, options]) =>
              (url as string).endsWith('/issues/42/comments') && options?.method === 'POST',
          )
          .map(([, options]) => (options?.body ?? '') as string);
      }

      it('posts the notice as its own comment next to the bundled out-of-diff summary', async () => {
        const getRequests = stubGithubApi();

        const batchResult = await githubPrReporter.postInlineComments(
          resultWithSkippedAspects,
          mockToken,
          '42',
          undefined,
          [inDiffIssue, outOfDiffIssue],
        );

        expect(getRequests().review.body).toContain('strict mode disabled');
        const notices = postedIssueComments();
        expect(notices).toHaveLength(1);
        expect(notices[0]).toContain('Strict ESLint Audit');
        expect(notices[0]).toContain('Docker is not installed');
        expect(batchResult.hasPostedSkippedAspectsNotice).toBe(true);
      });

      it('posts the notice even when there are no issues to post', async () => {
        stubGithubApi();

        await githubPrReporter.postInlineComments(
          resultWithSkippedAspects,
          mockToken,
          '42',
          undefined,
          [],
        );

        expect(postedIssueComments()).toHaveLength(1);
      });

      it('does not repeat a notice that is already on the PR', async () => {
        stubGithubApi([
          formatSkippedAspectsCommentBody(resultWithSkippedAspects.skippedAspects ?? []),
        ]);

        const batchResult = await githubPrReporter.postInlineComments(
          resultWithSkippedAspects,
          mockToken,
          '42',
          undefined,
          [],
        );

        expect(postedIssueComments()).toHaveLength(0);
        expect(batchResult.hasPostedSkippedAspectsNotice).toBeUndefined();
      });

      it('does not repeat a notice that was posted as a review body', async () => {
        const notice = formatSkippedAspectsCommentBody(
          resultWithSkippedAspects.skippedAspects ?? [],
        );
        const getRequests = stubGithubApi([], [null, notice]);

        const batchResult = await githubPrReporter.postInlineComments(
          resultWithSkippedAspects,
          mockToken,
          '42',
          undefined,
          [inDiffIssue],
        );

        expect(getRequests().review.body).toBeUndefined();
        expect(postedIssueComments()).toHaveLength(0);
        expect(batchResult.hasPostedSkippedAspectsNotice).toBeUndefined();
      });
    });

    it('should embed a GitHub suggestion block when the fix exactly matches the issue line', async () => {
      const getRequests = stubGithubApi();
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

      const commentBody = getRequests().review.comments?.[0]?.body ?? '';
      expect(commentBody).toContain('💡 **Suggested fix:** Replace with the fixed line.');
      expect(commentBody).toContain('```suggestion\nline three fixed\n```');
    });

    it('should fall back to before/after blocks when the fix does not match the issue line exactly', async () => {
      const getRequests = stubGithubApi();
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

      const commentBody = getRequests().review.comments?.[0]?.body ?? '';
      expect(commentBody).not.toContain('```suggestion');
      expect(commentBody).toContain('**Before:**');
      expect(commentBody).toContain('**After:**');
      expect(commentBody).toContain('a better implementation');
    });

    it('should embed a dedupe marker in every comment body', async () => {
      const getRequests = stubGithubApi();

      await githubPrReporter.postInlineComments(mockAuditResult, mockToken, '42', undefined, [
        inDiffIssue,
        outOfDiffIssue,
      ]);

      const requests = getRequests();
      expect(requests.review.comments?.[0]?.body).toContain(buildIssueMarker(inDiffIssue));
      expect(requests.review.body).toContain(buildIssueMarker(outOfDiffIssue));
    });

    it('should skip issues whose marker already exists in PR comments', async () => {
      const getRequests = stubGithubApi([`old comment\n${buildIssueMarker(inDiffIssue)}`]);

      const batchResult = await githubPrReporter.postInlineComments(
        mockAuditResult,
        mockToken,
        '42',
        undefined,
        [inDiffIssue],
      );

      expect(batchResult.skippedAlreadyPosted).toBe(1);
      expect(batchResult.postedInline).toBe(0);
      expect(getRequests().reviewCallCount).toBe(0);
    });

    it('should post issues in a changed file but outside the diff as file-level comments', async () => {
      const getRequests = stubGithubApi();
      const outsideDiffLineIssue: AuditIssue = {
        severity: 'low',
        message: 'Magic number detected',
        filePath: 'src/app.ts',
        line: 250,
        recommendation: 'Extract to a named constant.',
      };

      const batchResult = await githubPrReporter.postInlineComments(
        mockAuditResult,
        mockToken,
        '42',
        undefined,
        [outsideDiffLineIssue],
      );

      expect(batchResult.postedFileLevel).toBe(1);
      const fileLevelComment = getRequests().fileLevelComments[0];
      expect(fileLevelComment?.path).toBe('src/app.ts');
      expect(fileLevelComment?.subject_type).toBe('file');
      expect(fileLevelComment?.body).toContain('Magic number detected');
      expect(fileLevelComment?.body).toContain('src/app.ts:250');
    });

    it('should render a post plan without making any POST requests', async () => {
      const getRequests = stubGithubApi([buildIssueMarker(outOfDiffIssue)]);
      const outsideDiffLineIssue: AuditIssue = {
        severity: 'low',
        message: 'Magic number detected',
        filePath: 'src/app.ts',
        line: 250,
      };

      const poster = await githubPrReporter.createInlinePoster(mockToken, '42', undefined);
      const plan = poster.renderPlan([inDiffIssue, outsideDiffLineIssue, outOfDiffIssue]);

      expect(plan.skippedAlreadyPosted).toBe(1);
      expect(plan.comments).toHaveLength(2);
      expect(plan.comments[0]).toMatchObject({ placement: 'inline', target: 'src/app.ts:3' });
      expect(plan.comments[1]).toMatchObject({ placement: 'file', target: 'src/app.ts' });
      expect(plan.comments[0]?.body).toContain('Avoid using any');

      const requests = getRequests();
      expect(requests.reviewCallCount).toBe(0);
      expect(requests.fileLevelComments).toHaveLength(0);
    });

    it('should compute placement and already-posted state via createInlinePoster', async () => {
      stubGithubApi([buildIssueMarker(outOfDiffIssue)]);

      const poster = await githubPrReporter.createInlinePoster(mockToken, '42', undefined);

      expect(poster.getPlacement(inDiffIssue)).toBe('inline');
      expect(poster.getPlacement({ ...inDiffIssue, line: 250 })).toBe('file');
      expect(poster.getPlacement(outOfDiffIssue)).toBe('summary');
      expect(poster.isAlreadyPosted(outOfDiffIssue)).toBe(true);
      expect(poster.isAlreadyPosted(inDiffIssue)).toBe(false);
    });

    it('embeds the false-positive fingerprint marker when one is provided', async () => {
      stubGithubApi();

      const poster = await githubPrReporter.createInlinePoster(mockToken, '42', undefined);
      const fingerprints = new Map([[inDiffIssue, 'abc123']]);
      const plan = poster.renderPlan([inDiffIssue], undefined, fingerprints);

      expect(plan.comments[0]?.body).toContain(buildFalsePositiveMarker('abc123'));
    });

    it('omits the false-positive fingerprint marker when none is provided', async () => {
      stubGithubApi();

      const poster = await githubPrReporter.createInlinePoster(mockToken, '42', undefined);
      const plan = poster.renderPlan([inDiffIssue]);

      expect(plan.comments[0]?.body).not.toContain('tech-audit-fp:');
    });
  });

  describe('collectFalsePositiveMarks', () => {
    const parentComment = {
      id: 1,
      body: `Some issue found.\n\n${buildFalsePositiveMarker('abc123def4567890')}`,
      user: { login: 'tech-audit-bot' },
    };
    const unmarkedComment = {
      id: 2,
      body: 'A comment with no fingerprint marker.',
      user: { login: 'someone-else' },
    };

    function stubCommentsAndReactions(
      comments: ReadonlyArray<Record<string, unknown>>,
      reactionsByCommentId: Readonly<Record<number, ReadonlyArray<Record<string, unknown>>>> = {},
    ): ReturnType<typeof vi.fn> {
      const fetchMock = vi.fn(async (url: string) => {
        if (url.includes('/pulls/42/comments')) {
          return { ok: true, json: async () => comments } as unknown as Response;
        }
        const reactionMatch = /\/pulls\/comments\/(\d+)\/reactions/.exec(url);
        if (reactionMatch?.[1]) {
          const id = Number(reactionMatch[1]);
          return {
            ok: true,
            json: async () => reactionsByCommentId[id] ?? [],
          } as unknown as Response;
        }
        return { ok: true, json: async () => [] } as unknown as Response;
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    it('fetches the comment list only once for both the reply and reaction scans', async () => {
      const reply = {
        id: 2,
        body: '/tech-audit false-positive: this is intentional test-only code',
        user: { login: 'octocat' },
        in_reply_to_id: 1,
      };
      const fetchMock = stubCommentsAndReactions([parentComment, reply]);

      await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      const commentListCalls = fetchMock.mock.calls.filter(([url]) =>
        (url as string).includes('/pulls/42/comments?'),
      );
      expect(commentListCalls).toHaveLength(1);
    });

    it('resolves a reply to the fingerprint embedded in its parent comment', async () => {
      const reply = {
        id: 2,
        body: '/tech-audit false-positive: this is intentional test-only code',
        user: { login: 'octocat' },
        in_reply_to_id: 1,
      };
      stubCommentsAndReactions([parentComment, reply]);

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([
        {
          fingerprint: 'abc123def4567890',
          reason: 'this is intentional test-only code',
          markedBy: 'octocat',
        },
      ]);
    });

    it('is case-insensitive and trims the reason', async () => {
      const reply = {
        id: 2,
        body: '/TECH-AUDIT FALSE-POSITIVE:   trailing spaces reason   ',
        user: { login: 'octocat' },
        in_reply_to_id: 1,
      };
      stubCommentsAndReactions([parentComment, reply]);

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toHaveLength(1);
      expect(marks[0]?.reason).toBe('trailing spaces reason');
    });

    it('ignores replies that do not match the convention', async () => {
      const reply = {
        id: 2,
        body: 'thanks for flagging this, will fix',
        user: { login: 'octocat' },
        in_reply_to_id: 1,
      };
      stubCommentsAndReactions([parentComment, reply]);

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([]);
    });

    it('ignores replies whose parent comment has no fingerprint marker', async () => {
      const parentWithoutMarker = { id: 1, body: 'Some issue found.', user: { login: 'bot' } };
      const reply = {
        id: 2,
        body: '/tech-audit false-positive: nope',
        user: { login: 'octocat' },
        in_reply_to_id: 1,
      };
      stubCommentsAndReactions([parentWithoutMarker, reply]);

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([]);
    });

    it('ignores top-level comments that are not replies', async () => {
      const topLevel = {
        id: 2,
        body: '/tech-audit false-positive: reason',
        user: { login: 'octocat' },
      };
      stubCommentsAndReactions([parentComment, topLevel]);

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([]);
    });

    it('falls back to "unknown" when the reply has no user', async () => {
      const reply = {
        id: 2,
        body: '/tech-audit false-positive: reason',
        in_reply_to_id: 1,
      };
      stubCommentsAndReactions([parentComment, reply]);

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks[0]?.markedBy).toBe('unknown');
    });

    it('resolves a 👎 reaction to the fingerprint embedded in the comment', async () => {
      stubCommentsAndReactions([parentComment], {
        1: [{ id: 10, content: '-1', user: { login: 'octocat' } }],
      });

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([
        {
          fingerprint: 'abc123def4567890',
          reason: 'Marked via 👎 reaction',
          markedBy: 'octocat',
        },
      ]);
    });

    it('ignores non-thumbs-down reactions', async () => {
      stubCommentsAndReactions([parentComment], {
        1: [
          { id: 10, content: '+1', user: { login: 'octocat' } },
          { id: 11, content: 'heart', user: { login: 'octocat' } },
        ],
      });

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([]);
    });

    it('does not fetch reactions for comments without a fingerprint marker', async () => {
      const fetchMock = stubCommentsAndReactions([unmarkedComment]);

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([]);
      const reactionCalls = fetchMock.mock.calls.filter(([url]) =>
        (url as string).includes('/reactions'),
      );
      expect(reactionCalls).toHaveLength(0);
    });

    it('falls back to "unknown" when the reaction has no user', async () => {
      stubCommentsAndReactions([parentComment], {
        1: [{ id: 10, content: '-1' }],
      });

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks[0]?.markedBy).toBe('unknown');
    });

    it('prefers the explicit reply reason over the reaction placeholder for the same issue', async () => {
      const reply = {
        id: 2,
        body: '/tech-audit false-positive: this is intentional test-only code',
        user: { login: 'octocat' },
        in_reply_to_id: 1,
      };
      stubCommentsAndReactions([parentComment, reply], {
        1: [{ id: 10, content: '-1', user: { login: 'hubot' } }],
      });

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([
        {
          fingerprint: 'abc123def4567890',
          reason: 'this is intentional test-only code',
          markedBy: 'octocat',
        },
      ]);
    });

    it('skips a comment whose reactions request fails, but still processes others', async () => {
      const secondMarkedComment = {
        id: 3,
        body: `Another issue.\n\n${buildFalsePositiveMarker('fedcba9876543210')}`,
        user: { login: 'tech-audit-bot' },
      };
      vi.stubGlobal(
        'fetch',
        vi.fn(async (url: string) => {
          if (url.includes('/pulls/42/comments')) {
            return {
              ok: true,
              json: async () => [parentComment, secondMarkedComment],
            } as unknown as Response;
          }
          if (url.includes('/pulls/comments/1/reactions')) {
            return { ok: false } as unknown as Response;
          }
          if (url.includes('/pulls/comments/3/reactions')) {
            return {
              ok: true,
              json: async () => [{ id: 10, content: '-1', user: { login: 'octocat' } }],
            } as unknown as Response;
          }
          return { ok: true, json: async () => [] } as unknown as Response;
        }),
      );

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([
        {
          fingerprint: 'fedcba9876543210',
          reason: 'Marked via 👎 reaction',
          markedBy: 'octocat',
        },
      ]);
    });

    it('returns an empty array when listing comments fails', async () => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue({ ok: false } as unknown as Response));

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([]);
    });

    it('returns an empty array when listing comments throws', async () => {
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network error')));

      const marks = await collectFalsePositiveMarks('owner', 'repo', '42', mockToken);

      expect(marks).toEqual([]);
    });
  });

  describe('resolveFalsePositiveMarks', () => {
    it('keeps marks for different fingerprints from both sources', () => {
      const replyMark: FalsePositiveMark = {
        fingerprint: 'aaa',
        reason: 'reason a',
        markedBy: 'alice',
      };
      const reactionMark: FalsePositiveMark = {
        fingerprint: 'bbb',
        reason: 'reason b',
        markedBy: 'bob',
      };

      expect(resolveFalsePositiveMarks([replyMark], [reactionMark])).toEqual([
        replyMark,
        reactionMark,
      ]);
    });

    it('prefers the reply mark over the reaction mark for the same fingerprint', () => {
      const replyMark: FalsePositiveMark = {
        fingerprint: 'abc123',
        reason: 'this is intentional',
        markedBy: 'hubot',
      };
      const reactionMark: FalsePositiveMark = {
        fingerprint: 'abc123',
        reason: 'Marked via 👎 reaction',
        markedBy: 'octocat',
      };

      expect(resolveFalsePositiveMarks([replyMark], [reactionMark])).toEqual([replyMark]);
    });

    it('keeps the reaction mark when there is no reply for that fingerprint', () => {
      const reactionMark: FalsePositiveMark = {
        fingerprint: 'abc123',
        reason: 'Marked via 👎 reaction',
        markedBy: 'octocat',
      };

      expect(resolveFalsePositiveMarks([], [reactionMark])).toEqual([reactionMark]);
    });

    it('handles empty arrays', () => {
      expect(resolveFalsePositiveMarks([], [])).toEqual([]);
    });
  });
});
