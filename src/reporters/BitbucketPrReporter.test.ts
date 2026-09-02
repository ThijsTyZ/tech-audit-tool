import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AuditIssue, type AuditResult, type FixSuggestion } from '../types';
import {
  bitbucketPrReporter,
  buildFalsePositiveMarker,
  buildIssueMarker,
  collectFalsePositiveMarks,
  extractExistingMarkers,
  type FalsePositiveMark,
  findFalsePositiveMarksFromComments,
} from './BitbucketPrReporter';

const { mockExecAsync } = vi.hoisted(() => ({
  mockExecAsync:
    vi.fn<
      (
        file?: string,
        commandArguments?: ReadonlyArray<string>,
        options?: unknown,
      ) => Promise<{ stdout: string; stderr: string }>
    >(),
}));

vi.mock('node:child_process', () => {
  const customPromisifySymbol = Symbol.for('nodejs.util.promisify.custom');
  const execFileMock = vi.fn();
  (execFileMock as unknown as Record<symbol, unknown>)[customPromisifySymbol] = mockExecAsync;
  return { execFile: execFileMock };
});

const { mockGenerateMarkdown } = vi.hoisted(() => ({
  mockGenerateMarkdown: vi.fn().mockReturnValue('# Mock Bitbucket Report'),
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
  isPullRequestMode: true,
  aspects: [],
};

describe('BitbucketPrReporter', () => {
  const mockToken = { kind: 'bearer' as const, token: 'test-bitbucket-token' };
  const mockPrNumber = '42';

  beforeEach(() => {
    vi.clearAllMocks();
    process.env['BITBUCKET_WORKSPACE'] = 'my-workspace';
    process.env['BITBUCKET_REPO_SLUG'] = 'my-repo';

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: vi.fn().mockResolvedValue({ values: [] }),
        text: vi.fn<() => Promise<string>>().mockResolvedValue(''),
      } as unknown as Response),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['BITBUCKET_WORKSPACE'];
    delete process.env['BITBUCKET_REPO_SLUG'];
  });

  describe('buildIssueMarker', () => {
    it('produces a stable 12-char hash marker', () => {
      const issue: AuditIssue = {
        message: 'Avoid any',
        severity: 'high',
        filePath: 'src/index.ts',
        line: 10,
      };

      const marker1 = buildIssueMarker(issue);
      const marker2 = buildIssueMarker(issue);

      expect(marker1).toBe(marker2);
      expect(marker1).toMatch(/^<!-- tech-audit:[a-f0-9]{12} -->$/);
    });
  });

  describe('buildFalsePositiveMarker', () => {
    it('wraps the fingerprint in a false-positive marker', () => {
      expect(buildFalsePositiveMarker('fp-abc-123')).toBe('<!-- tech-audit-fp:fp-abc-123 -->');
    });
  });

  describe('getPullRequestUrl', () => {
    it('builds the Bitbucket PR URL from env vars or git remote', async () => {
      const url = await bitbucketPrReporter.getPullRequestUrl('42');
      expect(url).toBe('https://bitbucket.org/my-workspace/my-repo/pull-requests/42');
    });
  });

  describe('postComment', () => {
    it('creates a general comment with markdown report on the PR', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ id: 1 }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await bitbucketPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

      expect(fetchMock).toHaveBeenCalledWith(
        'https://api.bitbucket.org/2.0/repositories/my-workspace/my-repo/pullrequests/42/comments',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('# Mock Bitbucket Report') as unknown as string,
        }),
      );
    });
  });

  describe('extractExistingMarkers', () => {
    it('extracts issue markers from comment bodies', () => {
      const comments = [
        { id: 10, content: { raw: 'Comment 1 <!-- tech-audit:123456789abc -->' } },
        { id: 11, content: { raw: 'Reply to comment 1' } },
        { id: 20, content: { raw: 'Comment without marker' } },
      ];

      const markers = extractExistingMarkers(comments);
      expect(markers.has('<!-- tech-audit:123456789abc -->')).toBe(true);
      expect(markers.size).toBe(1);
    });

    it('extracts all markers from a summary comment containing multiple markers', () => {
      const comments = [
        {
          id: 10,
          content: {
            raw: 'Summary comment:\n- Issue 1 <!-- tech-audit:111111111111 -->\n- Issue 2 <!-- tech-audit:222222222222 -->\n- Issue 3 <!-- tech-audit:333333333333 -->',
          },
        },
      ];

      const markers = extractExistingMarkers(comments);
      expect(markers.size).toBe(3);
      expect(markers.has('<!-- tech-audit:111111111111 -->')).toBe(true);
      expect(markers.has('<!-- tech-audit:222222222222 -->')).toBe(true);
      expect(markers.has('<!-- tech-audit:333333333333 -->')).toBe(true);
    });
  });

  describe('findFalsePositiveMarksFromComments and collectFalsePositiveMarks', () => {
    it('extracts false positive marks from a reply carrying parent.id', () => {
      const comments = [
        {
          id: 10,
          content: {
            raw: 'Issue comment <!-- tech-audit:123456789abc --> <!-- tech-audit-fp:fp12345 -->',
          },
        },
        {
          id: 11,
          parent: { id: 10 },
          content: { raw: '/tech-audit false-positive: Intended design' },
          user: { display_name: 'Dev User' },
        },
      ];

      const marks = findFalsePositiveMarksFromComments(comments);
      expect(marks).toEqual([
        {
          fingerprint: 'fp12345',
          reason: 'Intended design',
          markedBy: 'Dev User',
        },
      ]);
    });

    it('ignores replies that are not marked with the false-positive command', () => {
      const comments = [
        { id: 10, content: { raw: 'Issue <!-- tech-audit-fp:fp1 -->' } },
        { id: 11, parent: { id: 10 }, content: { raw: 'Just a regular reply' } },
      ];

      expect(findFalsePositiveMarksFromComments(comments)).toEqual([]);
    });

    it('collectFalsePositiveMarks fetches comments and returns parsed marks', async () => {
      const mockComments = {
        values: [
          { id: 10, content: { raw: 'Issue <!-- tech-audit-fp:fp-secret -->' } },
          {
            id: 11,
            parent: { id: 10 },
            content: { raw: '/tech-audit false-positive: Test mock data' },
            user: { display_name: 'Alice' },
          },
        ],
      };

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: vi.fn().mockResolvedValue(mockComments),
        }),
      );

      const marks: ReadonlyArray<FalsePositiveMark> = await collectFalsePositiveMarks(
        'my-workspace',
        'my-repo',
        '42',
        mockToken,
      );

      expect(marks).toEqual([
        {
          fingerprint: 'fp-secret',
          reason: 'Test mock data',
          markedBy: 'Alice',
        },
      ]);
    });
  });

  describe('createInlinePoster', () => {
    const inlineIssue: AuditIssue = {
      message: 'Inline issue',
      severity: 'high',
      filePath: 'src/app.ts',
      line: 15,
    };
    const fileIssue: AuditIssue = {
      message: 'File level issue',
      severity: 'medium',
      filePath: 'src/app.ts',
      line: 999, // outside diff lines
    };
    const summaryIssue: AuditIssue = {
      message: 'Project summary issue',
      severity: 'low',
    };
    const mockIssues: ReadonlyArray<AuditIssue> = [inlineIssue, fileIssue, summaryIssue];

    function stubBasicFetch(): ReturnType<typeof vi.fn> {
      const fetchMock = vi.fn().mockImplementation((url: string): Promise<unknown> => {
        if (url.includes('/pullrequests/42/diff')) {
          return Promise.resolve({
            ok: true,
            text: (): Promise<string> =>
              Promise.resolve(
                ['+++ b/src/app.ts', '@@ -1,10 +14,3 @@', ' line 14', '+line 15', '+line 16'].join(
                  '\n',
                ),
              ),
          });
        }
        if (url.includes('/pullrequests/42/comments')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> => Promise.resolve({ values: [] }),
          });
        }
        if (url.endsWith('/pullrequests/42')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve({
                id: 42,
                title: 'PR',
                source: {
                  branch: { name: 'feature' },
                  commit: { hash: 'head-sha-123' },
                  repository: { full_name: 'my-workspace/my-repo' },
                },
                destination: {
                  branch: { name: 'main' },
                  repository: { full_name: 'my-workspace/my-repo' },
                },
                links: {
                  html: { href: 'https://bitbucket.org/my-workspace/my-repo/pull-requests/42' },
                },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: (): Promise<unknown> => Promise.resolve({ id: 999 }),
        });
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    it('classifies placements correctly using the diff endpoint', async () => {
      stubBasicFetch();

      const poster = await bitbucketPrReporter.createInlinePoster(mockToken, '42', undefined);

      expect(poster.getPlacement(inlineIssue)).toBe('inline');
      expect(poster.getPlacement(fileIssue)).toBe('file');
      expect(poster.getPlacement(summaryIssue)).toBe('summary');
    });

    it('aborts instead of posting when fetching existing comments fails', async () => {
      const fetchMock = vi.fn().mockImplementation((url: string): Promise<unknown> => {
        if (url.includes('/pullrequests/42/comments')) {
          return Promise.resolve({
            ok: false,
            status: 403,
            statusText: 'Forbidden',
            text: (): Promise<string> => Promise.resolve('insufficient permissions'),
          });
        }
        if (url.includes('/pullrequests/42/diff')) {
          return Promise.resolve({ ok: true, text: (): Promise<string> => Promise.resolve('') });
        }
        return Promise.resolve({
          ok: true,
          json: (): Promise<unknown> => Promise.resolve({ id: 42 }),
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(
        bitbucketPrReporter.createInlinePoster(mockToken, '42', undefined),
      ).rejects.toThrow(/Bitbucket API error fetching comments/);
    });

    it('renders a plan with inline, file, and summary comments', async () => {
      stubBasicFetch();

      const fixMap = new Map<AuditIssue, FixSuggestion>([
        [
          inlineIssue,
          {
            filePath: 'src/app.ts',
            issue: inlineIssue,
            originalCode: 'const x = 1;',
            suggestedCode: 'const x = 2;',
            explanation: 'Change value',
          },
        ],
      ]);

      const fingerprintMap = new Map<AuditIssue, string>([
        [inlineIssue, 'fp-inline-1'],
        [fileIssue, 'fp-file-2'],
      ]);

      const poster = await bitbucketPrReporter.createInlinePoster(mockToken, '42', undefined);
      const plan = poster.renderPlan(mockIssues, fixMap, fingerprintMap);

      expect(plan.comments).toHaveLength(3);
      expect(plan.comments[0]?.placement).toBe('inline');
      expect(plan.comments[0]?.target).toBe('src/app.ts:15');
      expect(plan.comments[0]?.body).toContain('Suggested fix:');
      expect(plan.comments[0]?.body).toContain('<!-- tech-audit-fp:fp-inline-1 -->');

      expect(plan.comments[1]?.placement).toBe('file');
      expect(plan.comments[1]?.target).toBe('src/app.ts');

      expect(plan.comments[2]?.placement).toBe('summary');
      expect(plan.comments[2]?.target).toBe('PR summary comment');
    });

    it('posts one comment per outside-diff issue so false-positive markers stay unambiguous', async () => {
      stubBasicFetch();

      const secondSummaryIssue: AuditIssue = {
        message: 'Second summary issue',
        severity: 'low',
      };
      const fingerprintMap = new Map<AuditIssue, string>([
        [summaryIssue, 'fp-summary-1'],
        [secondSummaryIssue, 'fp-summary-2'],
      ]);

      const poster = await bitbucketPrReporter.createInlinePoster(mockToken, '42', undefined);
      const plan = poster.renderPlan([summaryIssue, secondSummaryIssue], undefined, fingerprintMap);

      const summaryComments = plan.comments.filter((comment) => comment.placement === 'summary');
      expect(summaryComments).toHaveLength(2);
      expect(summaryComments[0]?.body).toContain('<!-- tech-audit-fp:fp-summary-1 -->');
      expect(summaryComments[0]?.body).not.toContain('fp-summary-2');
      expect(summaryComments[1]?.body).toContain('<!-- tech-audit-fp:fp-summary-2 -->');
      expect(summaryComments[1]?.body).not.toContain('fp-summary-1');
    });

    it('postBatch posts comments to Bitbucket and skips already posted issues', async () => {
      const alreadyPostedMarker = buildIssueMarker(inlineIssue);

      const fetchMock = vi.fn().mockImplementation((url: string): Promise<unknown> => {
        if (url.includes('/pullrequests/42/comments')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve({
                values: [{ id: 1, content: { raw: `Existing issue ${alreadyPostedMarker}` } }],
              }),
          });
        }
        if (url.includes('/pullrequests/42/diff')) {
          return Promise.resolve({
            ok: true,
            text: (): Promise<string> =>
              Promise.resolve(
                ['+++ b/src/app.ts', '@@ -1,10 +14,3 @@', ' line 14', '+line 15', '+line 16'].join(
                  '\n',
                ),
              ),
          });
        }
        if (url.endsWith('/pullrequests/42')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve({
                id: 42,
                title: 'PR',
                source: {
                  branch: { name: 'feature' },
                  commit: { hash: 'head-sha-123' },
                  repository: { full_name: 'my-workspace/my-repo' },
                },
                destination: {
                  branch: { name: 'main' },
                  repository: { full_name: 'my-workspace/my-repo' },
                },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: (): Promise<unknown> => Promise.resolve({ id: 999 }),
        });
      });

      vi.stubGlobal('fetch', fetchMock);

      const poster = await bitbucketPrReporter.createInlinePoster(mockToken, '42', undefined);
      const result = await poster.postBatch(mockIssues);

      expect(result.skippedAlreadyPosted).toBe(1);
      expect(result.postedFileLevel).toBe(1);
      expect(result.postedSummary).toBe(1);
    });
  });
});
