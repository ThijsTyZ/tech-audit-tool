import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AuditIssue, type AuditResult, type FixSuggestion } from '../types';
import {
  buildFalsePositiveMarker,
  buildIssueMarker,
  collectFalsePositiveMarks,
  extractExistingMarkers,
  findFalsePositiveMarksFromDiscussions,
  type FalsePositiveMark,
  gitlabMrReporter,
} from './GitlabMrReporter';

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
  mockGenerateMarkdown: vi.fn().mockReturnValue('# Mock GitLab Report'),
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

describe('GitlabMrReporter', () => {
  const mockToken = { token: 'test-gitlab-token', headerName: 'PRIVATE-TOKEN' as const };
  const mockMrNumber = '42';

  beforeEach(() => {
    vi.clearAllMocks();
    process.env['CI_SERVER_URL'] = 'https://gitlab.com';
    process.env['CI_PROJECT_PATH'] = 'my-group/my-project';

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: vi.fn().mockResolvedValue([]),
        text: vi.fn<() => Promise<string>>().mockResolvedValue(''),
      } as unknown as Response),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['CI_SERVER_URL'];
    delete process.env['CI_PROJECT_PATH'];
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
    it('builds the GitLab MR URL from env vars or git remote', async () => {
      const url = await gitlabMrReporter.getPullRequestUrl('42');
      expect(url).toBe('https://gitlab.com/my-group/my-project/-/merge_requests/42');
    });
  });

  describe('postComment', () => {
    it('creates a summary discussion with markdown report on the MR', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ id: 'd1' }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await gitlabMrReporter.postComment(mockAuditResult, mockToken, mockMrNumber);

      expect(fetchMock).toHaveBeenCalledWith(
        'https://gitlab.com/api/v4/projects/my-group%2Fmy-project/merge_requests/42/discussions',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('# Mock GitLab Report') as unknown as string,
        }),
      );
    });
  });

  describe('extractExistingMarkers', () => {
    it('extracts issue markers from discussion notes', () => {
      const discussions = [
        {
          id: '1',
          notes: [
            { id: 10, body: 'Comment 1 <!-- tech-audit:123456789abc -->' },
            { id: 11, body: 'Reply to comment 1' },
          ],
        },
        {
          id: '2',
          notes: [{ id: 20, body: 'Comment without marker' }],
        },
      ];

      const markers = extractExistingMarkers(discussions);
      expect(markers.has('<!-- tech-audit:123456789abc -->')).toBe(true);
      expect(markers.size).toBe(1);
    });

    it('extracts all markers from a summary comment containing multiple markers', () => {
      const discussions = [
        {
          id: '1',
          notes: [
            {
              id: 10,
              body: 'Summary comment:\n- Issue 1 <!-- tech-audit:111111111111 -->\n- Issue 2 <!-- tech-audit:222222222222 -->\n- Issue 3 <!-- tech-audit:333333333333 -->',
            },
          ],
        },
      ];

      const markers = extractExistingMarkers(discussions);
      expect(markers.size).toBe(3);
      expect(markers.has('<!-- tech-audit:111111111111 -->')).toBe(true);
      expect(markers.has('<!-- tech-audit:222222222222 -->')).toBe(true);
      expect(markers.has('<!-- tech-audit:333333333333 -->')).toBe(true);
    });
  });

  describe('findFalsePositiveMarksFromDiscussions and collectFalsePositiveMarks', () => {
    it('extracts false positive marks from discussion note replies', () => {
      const discussions = [
        {
          id: '1',
          notes: [
            {
              id: 10,
              body: 'Issue comment <!-- tech-audit:123456789abc --> <!-- tech-audit-fp:fp12345 -->',
            },
            {
              id: 11,
              body: '/tech-audit false-positive: Intended design',
              author: { name: 'Dev User' },
            },
          ],
        },
      ];

      const marks = findFalsePositiveMarksFromDiscussions(discussions);
      expect(marks).toEqual([
        {
          fingerprint: 'fp12345',
          reason: 'Intended design',
          markedBy: 'Dev User',
        },
      ]);
    });

    it('collectFalsePositiveMarks fetches discussions and returns parsed marks', async () => {
      const mockDiscussions = [
        {
          id: '1',
          notes: [
            {
              id: 10,
              body: 'Issue <!-- tech-audit-fp:fp-secret -->',
            },
            {
              id: 11,
              body: '/tech-audit false-positive: Test mock data',
              author: { name: 'Alice' },
            },
          ],
        },
      ];

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          json: vi.fn().mockResolvedValue(mockDiscussions),
        }),
      );

      const marks: ReadonlyArray<FalsePositiveMark> = await collectFalsePositiveMarks(
        'https://gitlab.com',
        'my-group/my-project',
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
        if (url.includes('/merge_requests/42/changes')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve({
                changes: [
                  {
                    old_path: 'src/app.ts',
                    new_path: 'src/app.ts',
                    diff: '@@ -1,10 +14,3 @@\n line 14\n+line 15\n+line 16\n',
                  },
                ],
                diff_refs: { base_sha: 'base', start_sha: 'start', head_sha: 'head-sha-123' },
              }),
          });
        }
        if (url.includes('/merge_requests/42/discussions')) {
          return Promise.resolve({ ok: true, json: (): Promise<unknown> => Promise.resolve([]) });
        }
        if (url.endsWith('/merge_requests/42')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve({
                iid: 42,
                title: 'MR',
                source_branch: 'feature',
                target_branch: 'main',
                web_url: 'https://gitlab.com/my-group/my-project/-/merge_requests/42',
                source_project_id: 1,
                target_project_id: 1,
                diff_refs: { base_sha: 'base', start_sha: 'start', head_sha: 'head-sha-123' },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: (): Promise<unknown> => Promise.resolve({ id: 'd-new' }),
        });
      });
      vi.stubGlobal('fetch', fetchMock);
      return fetchMock;
    }

    it('classifies placements correctly using the changes endpoint', async () => {
      stubBasicFetch();

      const poster = await gitlabMrReporter.createInlinePoster(mockToken, '42', undefined);

      expect(poster.getPlacement(inlineIssue)).toBe('inline');
      expect(poster.getPlacement(fileIssue)).toBe('file');
      expect(poster.getPlacement(summaryIssue)).toBe('summary');
    });

    it('aborts instead of posting when fetching existing discussions fails', async () => {
      const fetchMock = vi.fn().mockImplementation((url: string): Promise<unknown> => {
        if (url.includes('/merge_requests/42/discussions')) {
          return Promise.resolve({
            ok: false,
            status: 403,
            statusText: 'Forbidden',
            text: (): Promise<string> => Promise.resolve('insufficient permissions'),
          });
        }
        if (url.includes('/merge_requests/42/changes')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> => Promise.resolve({ changes: [] }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: (): Promise<unknown> => Promise.resolve({ iid: 42 }),
        });
      });
      vi.stubGlobal('fetch', fetchMock);

      await expect(gitlabMrReporter.createInlinePoster(mockToken, '42', undefined)).rejects.toThrow(
        /GitLab API error fetching discussions/,
      );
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

      const poster = await gitlabMrReporter.createInlinePoster(mockToken, '42', undefined);
      const plan = poster.renderPlan(mockIssues, fixMap, fingerprintMap);

      expect(plan.comments).toHaveLength(3);
      expect(plan.comments[0]?.placement).toBe('inline');
      expect(plan.comments[0]?.target).toBe('src/app.ts:15');
      expect(plan.comments[0]?.body).toContain('Suggested fix:');
      expect(plan.comments[0]?.body).toContain('<!-- tech-audit-fp:fp-inline-1 -->');

      expect(plan.comments[1]?.placement).toBe('file');
      expect(plan.comments[1]?.target).toBe('src/app.ts');

      expect(plan.comments[2]?.placement).toBe('summary');
      expect(plan.comments[2]?.target).toBe('MR summary discussion');
    });

    it('posts one discussion per outside-diff issue so false-positive markers stay unambiguous', async () => {
      stubBasicFetch();

      const secondSummaryIssue: AuditIssue = {
        message: 'Second summary issue',
        severity: 'low',
      };
      const fingerprintMap = new Map<AuditIssue, string>([
        [summaryIssue, 'fp-summary-1'],
        [secondSummaryIssue, 'fp-summary-2'],
      ]);

      const poster = await gitlabMrReporter.createInlinePoster(mockToken, '42', undefined);
      const plan = poster.renderPlan([summaryIssue, secondSummaryIssue], undefined, fingerprintMap);

      const summaryComments = plan.comments.filter((comment) => comment.placement === 'summary');
      expect(summaryComments).toHaveLength(2);
      expect(summaryComments[0]?.body).toContain('<!-- tech-audit-fp:fp-summary-1 -->');
      expect(summaryComments[0]?.body).not.toContain('fp-summary-2');
      expect(summaryComments[1]?.body).toContain('<!-- tech-audit-fp:fp-summary-2 -->');
      expect(summaryComments[1]?.body).not.toContain('fp-summary-1');
    });

    it('postBatch posts discussions to GitLab and skips already posted issues', async () => {
      const alreadyPostedMarker = buildIssueMarker(inlineIssue);

      const fetchMock = vi.fn().mockImplementation((url: string): Promise<unknown> => {
        if (url.includes('/merge_requests/42/discussions')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve([
                { id: '1', notes: [{ id: 10, body: `Existing issue ${alreadyPostedMarker}` }] },
              ]),
          });
        }
        if (url.includes('/merge_requests/42/changes')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve({
                changes: [
                  {
                    old_path: 'src/app.ts',
                    new_path: 'src/app.ts',
                    diff: '@@ -1,10 +14,3 @@\n line 14\n+line 15\n+line 16\n',
                  },
                ],
                diff_refs: { base_sha: 'base', start_sha: 'start', head_sha: 'head-sha-123' },
              }),
          });
        }
        if (url.endsWith('/merge_requests/42')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve({
                iid: 42,
                title: 'MR',
                source_branch: 'feature',
                target_branch: 'main',
                web_url: 'https://gitlab.com/my-group/my-project/-/merge_requests/42',
                source_project_id: 1,
                target_project_id: 1,
                diff_refs: { base_sha: 'base', start_sha: 'start', head_sha: 'head-sha-123' },
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: (): Promise<unknown> => Promise.resolve({ id: 'd-new' }),
        });
      });

      vi.stubGlobal('fetch', fetchMock);

      const poster = await gitlabMrReporter.createInlinePoster(mockToken, '42', undefined);
      const result = await poster.postBatch(mockIssues);

      expect(result.skippedAlreadyPosted).toBe(1);
      expect(result.postedFileLevel).toBe(1);
      expect(result.postedSummary).toBe(1);
    });
  });
});
