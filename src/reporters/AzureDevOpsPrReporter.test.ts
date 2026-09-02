import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AuditIssue, type AuditResult, type FixSuggestion } from '../types';
import {
  azureDevOpsPrReporter,
  buildFalsePositiveMarker,
  buildIssueMarker,
  collectFalsePositiveMarks,
  extractExistingMarkers,
  findFalsePositiveMarksFromThreads,
  type FalsePositiveMark,
} from './AzureDevOpsPrReporter';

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
  mockGenerateMarkdown: vi.fn().mockReturnValue('# Mock Azure Report'),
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

describe('AzureDevOpsPrReporter', () => {
  const mockToken = 'test-azure-pat';
  const mockPrNumber = '42';

  beforeEach(() => {
    vi.clearAllMocks();
    process.env['SYSTEM_TEAMFOUNDATIONCOLLECTIONURI'] = 'https://dev.azure.com/my-org';
    process.env['SYSTEM_TEAMPROJECT'] = 'my-project';
    process.env['BUILD_REPOSITORY_NAME'] = 'my-repo';

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: vi.fn().mockResolvedValue({ value: [] }),
        text: vi.fn<() => Promise<string>>().mockResolvedValue(''),
      } as unknown as Response),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env['SYSTEM_TEAMFOUNDATIONCOLLECTIONURI'];
    delete process.env['SYSTEM_TEAMPROJECT'];
    delete process.env['BUILD_REPOSITORY_NAME'];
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
    it('builds the Azure DevOps PR URL from env vars or git remote', async () => {
      const url = await azureDevOpsPrReporter.getPullRequestUrl('42');
      expect(url).toBe('https://dev.azure.com/my-org/my-project/_git/my-repo/pullrequest/42');
    });
  });

  describe('postComment', () => {
    it('creates a summary thread with markdown report on the PR', async () => {
      const fetchMock = vi.fn().mockResolvedValue({
        ok: true,
        json: vi.fn().mockResolvedValue({ id: 1 }),
      });
      vi.stubGlobal('fetch', fetchMock);

      await azureDevOpsPrReporter.postComment(mockAuditResult, mockToken, mockPrNumber);

      expect(fetchMock).toHaveBeenCalledWith(
        'https://dev.azure.com/my-org/my-project/_apis/git/repositories/my-repo/pullRequests/42/threads?api-version=7.1-preview.1',
        expect.objectContaining({
          method: 'POST',
          body: expect.stringContaining('# Mock Azure Report') as unknown as string,
        }),
      );
    });
  });

  describe('extractExistingMarkers', () => {
    it('extracts issue markers from threads comments', () => {
      const threads = [
        {
          id: 1,
          comments: [
            { id: 10, content: 'Comment 1 <!-- tech-audit:123456789abc -->' },
            { id: 11, content: 'Reply to comment 1' },
          ],
        },
        {
          id: 2,
          comments: [{ id: 20, content: 'Comment without marker' }],
        },
      ];

      const markers = extractExistingMarkers(threads);
      expect(markers.has('<!-- tech-audit:123456789abc -->')).toBe(true);
      expect(markers.size).toBe(1);
    });

    it('extracts all markers from a summary comment containing multiple markers', () => {
      const threads = [
        {
          id: 1,
          comments: [
            {
              id: 10,
              content:
                'Summary comment:\n- Issue 1 <!-- tech-audit:111111111111 -->\n- Issue 2 <!-- tech-audit:222222222222 -->\n- Issue 3 <!-- tech-audit:333333333333 -->',
            },
          ],
        },
      ];

      const markers = extractExistingMarkers(threads);
      expect(markers.size).toBe(3);
      expect(markers.has('<!-- tech-audit:111111111111 -->')).toBe(true);
      expect(markers.has('<!-- tech-audit:222222222222 -->')).toBe(true);
      expect(markers.has('<!-- tech-audit:333333333333 -->')).toBe(true);
    });
  });

  describe('findFalsePositiveMarksFromThreads and collectFalsePositiveMarks', () => {
    it('extracts false positive marks from thread comment replies', () => {
      const threads = [
        {
          id: 1,
          comments: [
            {
              id: 10,
              parentCommentId: 0,
              content:
                'Issue comment <!-- tech-audit:123456789abc --> <!-- tech-audit-fp:fp12345 -->',
            },
            {
              id: 11,
              parentCommentId: 10,
              content: '/tech-audit false-positive: Intended design',
              author: { displayName: 'Dev User' },
            },
          ],
        },
      ];

      const marks = findFalsePositiveMarksFromThreads(threads);
      expect(marks).toEqual([
        {
          fingerprint: 'fp12345',
          reason: 'Intended design',
          markedBy: 'Dev User',
        },
      ]);
    });

    it('collectFalsePositiveMarks fetches threads and returns parsed marks', async () => {
      const mockThreads = {
        value: [
          {
            id: 1,
            comments: [
              {
                id: 10,
                parentCommentId: 0,
                content: 'Issue <!-- tech-audit-fp:fp-secret -->',
              },
              {
                id: 11,
                parentCommentId: 10,
                content: '/tech-audit false-positive: Test mock data',
                author: { displayName: 'Alice' },
              },
            ],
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

      const marks: ReadonlyArray<FalsePositiveMark> = await collectFalsePositiveMarks(
        'https://dev.azure.com/my-org',
        'my-project',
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

    it('classifies placements correctly with git diff', async () => {
      mockExecAsync.mockImplementation(
        async (
          _file?: string,
          commandArguments?: ReadonlyArray<string>,
        ): Promise<{ stdout: string; stderr: string }> => {
          if (commandArguments?.[0] === 'diff') {
            return {
              stdout: '+++ b/src/app.ts\n@@ -1,10 +15,5 @@\n+line 15\n+line 16\n',
              stderr: '',
            };
          }
          if (commandArguments?.[0] === 'rev-parse') {
            return { stdout: 'commit-sha-123\n', stderr: '' };
          }
          return { stdout: '', stderr: '' };
        },
      );

      const poster = await azureDevOpsPrReporter.createInlinePoster(mockToken, '42', '/mock/root');

      expect(poster.getPlacement(inlineIssue)).toBe('inline');
      expect(poster.getPlacement(fileIssue)).toBe('file');
      expect(poster.getPlacement(summaryIssue)).toBe('summary');
    });

    it('builds git diff using PR base branch and head SHA from PR info', async () => {
      const mockPrInfo = {
        pullRequestId: 42,
        title: 'Feature PR',
        targetRefName: 'refs/heads/develop',
        sourceRefName: 'refs/heads/feature/xyz',
        lastMergeSourceCommit: { commitId: 'abc123456789' },
        repository: { remoteUrl: 'https://dev.azure.com/my-org/my-project/_git/my-repo' },
      };

      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue({
          ok: true,
          status: 200,
          json: vi.fn().mockResolvedValue(mockPrInfo),
        } as unknown as Response),
      );

      const diffCommandsRun: Array<string> = [];
      mockExecAsync.mockImplementation(
        async (
          file?: string,
          commandArguments?: ReadonlyArray<string>,
        ): Promise<{ stdout: string; stderr: string }> => {
          if (commandArguments) diffCommandsRun.push([file, ...commandArguments].join(' '));
          if (commandArguments?.[0] === 'diff') {
            return {
              stdout: '+++ b/src/app.ts\n@@ -1,10 +15,5 @@\n+line 15\n',
              stderr: '',
            };
          }
          return { stdout: '', stderr: '' };
        },
      );

      await azureDevOpsPrReporter.createInlinePoster(mockToken, '42', '/mock/root');

      expect(diffCommandsRun).toContain('git diff -U0 origin/develop...abc123456789');
    });

    it('renders a plan with inline, file, and summary comments', async () => {
      mockExecAsync.mockImplementation(
        async (
          _file?: string,
          commandArguments?: ReadonlyArray<string>,
        ): Promise<{ stdout: string; stderr: string }> => {
          if (commandArguments?.[0] === 'diff') {
            return {
              stdout: '+++ b/src/app.ts\n@@ -1,10 +15,5 @@\n+line 15\n+line 16\n',
              stderr: '',
            };
          }
          return { stdout: 'commit-123\n', stderr: '' };
        },
      );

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

      const poster = await azureDevOpsPrReporter.createInlinePoster(mockToken, '42', '/mock/root');
      const plan = poster.renderPlan(mockIssues, fixMap, fingerprintMap);

      expect(plan.comments).toHaveLength(3);
      expect(plan.comments[0]?.placement).toBe('inline');
      expect(plan.comments[0]?.target).toBe('src/app.ts:15');
      expect(plan.comments[0]?.body).toContain('Suggested fix:');
      expect(plan.comments[0]?.body).toContain('<!-- tech-audit-fp:fp-inline-1 -->');

      expect(plan.comments[1]?.placement).toBe('file');
      expect(plan.comments[1]?.target).toBe('src/app.ts');

      expect(plan.comments[2]?.placement).toBe('summary');
      expect(plan.comments[2]?.target).toBe('PR summary thread');
    });

    it('posts one thread per outside-diff issue so false-positive markers stay unambiguous', async () => {
      mockExecAsync.mockImplementation(
        async (
          _file?: string,
          commandArguments?: ReadonlyArray<string>,
        ): Promise<{ stdout: string; stderr: string }> => {
          if (commandArguments?.[0] === 'diff') {
            return {
              stdout: '+++ b/src/app.ts\n@@ -1,10 +15,5 @@\n+line 15\n+line 16\n',
              stderr: '',
            };
          }
          return { stdout: 'commit-123\n', stderr: '' };
        },
      );

      const secondSummaryIssue: AuditIssue = {
        message: 'Second summary issue',
        severity: 'low',
      };
      const fingerprintMap = new Map<AuditIssue, string>([
        [summaryIssue, 'fp-summary-1'],
        [secondSummaryIssue, 'fp-summary-2'],
      ]);

      const poster = await azureDevOpsPrReporter.createInlinePoster(mockToken, '42', '/mock/root');
      const plan = poster.renderPlan([summaryIssue, secondSummaryIssue], undefined, fingerprintMap);

      const summaryComments = plan.comments.filter((comment) => comment.placement === 'summary');
      expect(summaryComments).toHaveLength(2);
      expect(summaryComments[0]?.body).toContain('<!-- tech-audit-fp:fp-summary-1 -->');
      expect(summaryComments[0]?.body).not.toContain('fp-summary-2');
      expect(summaryComments[1]?.body).toContain('<!-- tech-audit-fp:fp-summary-2 -->');
      expect(summaryComments[1]?.body).not.toContain('fp-summary-1');
    });

    it('postBatch posts threads to Azure DevOps and skips already posted issues', async () => {
      const alreadyPostedMarker = buildIssueMarker(inlineIssue);
      const mockThreadsResponse = {
        value: [
          {
            id: 1,
            comments: [{ id: 10, content: `Existing issue ${alreadyPostedMarker}` }],
          },
        ],
      };

      const fetchMock = vi.fn().mockImplementation((url: string): Promise<unknown> => {
        if (url.includes('/threads?')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> => Promise.resolve(mockThreadsResponse),
          });
        }
        if (url.includes('/pullRequests/42?')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve({
                pullRequestId: 42,
                title: 'PR',
                sourceRefName: 'refs/heads/feature',
                targetRefName: 'refs/heads/main',
                lastMergeSourceCommit: { commitId: 'head-sha-123' },
                repository: { id: 'repo', name: 'my-repo', remoteUrl: 'https://...' },
              }),
          });
        }
        if (url.includes('/iterations?')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> => Promise.resolve({ value: [{ id: 1 }] }),
          });
        }
        if (url.includes('/iterations/1/changes')) {
          return Promise.resolve({
            ok: true,
            json: (): Promise<unknown> =>
              Promise.resolve({
                changeEntries: [{ item: { path: '/src/app.ts', isFolder: false } }],
              }),
          });
        }
        return Promise.resolve({
          ok: true,
          json: (): Promise<unknown> => Promise.resolve({ id: 99 }),
        });
      });

      vi.stubGlobal('fetch', fetchMock);

      const poster = await azureDevOpsPrReporter.createInlinePoster(mockToken, '42', undefined);
      const result = await poster.postBatch(mockIssues);

      expect(result.skippedAlreadyPosted).toBe(1);
      expect(result.postedFileLevel).toBe(1);
      expect(result.postedSummary).toBe(1);
    });
  });
});
