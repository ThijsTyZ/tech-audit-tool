import { describe, expect, it, vi } from 'vitest';

import {
  createInlinePoster,
  createPrReporter,
  extractIssueMarkers,
  formatInlineCommentBody,
  formatSkippedAspectsCommentBody,
  formatSummaryIssueBody,
  sanitizeResultForComment,
  toUnrunAspects,
  type PrPlatformAdapter,
  type RenderedComments,
} from './BasePrReporter';
import { type AspectId, type AuditIssue, type SkippedAspect } from '../../types';

const skippedAspects: ReadonlyArray<SkippedAspect> = [
  {
    aspectId: 'strict-eslint' as AspectId,
    aspectName: 'Strict ESLint Audit',
    reason: 'Docker is not installed',
  },
  {
    aspectId: 'sonarjs' as AspectId,
    aspectName: 'SonarJS Analysis',
    reason: 'Docker is not installed',
  },
];

function createAdapter(
  existingCommentBodies: ReadonlyArray<string> = [],
): PrPlatformAdapter & { readonly published: Array<RenderedComments> } {
  const published: Array<RenderedComments> = [];
  return {
    published,
    diffLines: new Map([['src/app.ts', new Set([3])]]),
    existingMarkers: extractIssueMarkers(existingCommentBodies),
    format: {
      buildPermalink: (filePath: string): string => `https://example.test/${filePath}`,
      falsePositiveHint: 'reply',
      canUseSuggestionBlocks: false,
    },
    canPostPositionedComments: true,
    summaryStyle: 'bundled',
    changeRequestLabel: 'PR',
    summaryTarget: 'PR summary comment',
    publish: (comments): Promise<void> => {
      published.push(comments);
      return Promise.resolve();
    },
  };
}

describe('toUnrunAspects', () => {
  it('lists failed aspects before skipped ones and marks their reason as a failure', () => {
    const unrun = toUnrunAspects({
      failedAspects: [
        {
          aspectId: 'secrets' as AspectId,
          aspectName: 'Secrets',
          reason: 'Timed out after 180s',
          isTimeout: true,
        },
      ],
      skippedAspects,
    });

    expect(unrun).toEqual([
      { aspectId: 'secrets', aspectName: 'Secrets', reason: 'failed — Timed out after 180s' },
      ...skippedAspects,
    ]);
    expect(formatSkippedAspectsCommentBody(unrun)).toContain(
      '- **Secrets**: failed — Timed out after 180s',
    );
  });

  it('lists an aspect whose AI analysis is incomplete', () => {
    const unrun = toUnrunAspects({
      aspects: [
        {
          aspectId: 'naming-analysis' as AspectId,
          aspectName: 'Naming Analysis',
          score: 90,
          summary: '',
          details: '',
          issues: [],
          aiCoverage: {
            analysedChunkCount: 1,
            totalChunkCount: 2,
            isTruncated: false,
            invalidItemCount: 0,
          },
        },
      ],
    });

    expect(unrun).toEqual([
      {
        aspectId: 'naming-analysis',
        aspectName: 'Naming Analysis',
        reason:
          'partial AI analysis — only 1 of 2 AI calls succeeded, so part of the change was not analysed',
      },
    ]);
  });

  it('is empty when every aspect ran', () => {
    expect(toUnrunAspects({})).toEqual([]);
  });
});

describe('formatSkippedAspectsCommentBody', () => {
  it('lists every skipped aspect with its reason and a dedupe marker', () => {
    const body = formatSkippedAspectsCommentBody(skippedAspects);

    expect(body).toContain('2 aspect(s) did not run');
    expect(body).toContain('- **Strict ESLint Audit**: Docker is not installed');
    expect(body).toContain('- **SonarJS Analysis**: Docker is not installed');
    expect(extractIssueMarkers([body]).size).toBe(1);
  });

  it('uses a different marker when the skipped set changes', () => {
    const [first] = extractIssueMarkers([formatSkippedAspectsCommentBody(skippedAspects)]);
    const [second] = extractIssueMarkers([
      formatSkippedAspectsCommentBody(skippedAspects.slice(0, 1)),
    ]);

    expect(first).not.toBe(second);
  });

  it('uses the same marker for the same set in a different order', () => {
    const [first] = extractIssueMarkers([formatSkippedAspectsCommentBody(skippedAspects)]);
    const [second] = extractIssueMarkers([
      formatSkippedAspectsCommentBody(skippedAspects.toReversed()),
    ]);

    expect(first).toBe(second);
  });
});

describe('createInlinePoster with skipped aspects', () => {
  const summaryIssue: AuditIssue = { message: 'Project-wide issue', severity: 'low' };

  it('publishes the notice as a summary comment after the issue summary', async () => {
    const adapter = createAdapter();
    const poster = createInlinePoster(adapter);

    const result = await poster.postBatch([summaryIssue], undefined, undefined, skippedAspects);

    const summaries = adapter.published[0]?.summary ?? [];
    expect(summaries).toHaveLength(2);
    expect(summaries[0]).toContain('Project-wide issue');
    expect(summaries[1]).toContain('Strict ESLint Audit');
    expect(result).toMatchObject({ postedSummary: 1, hasPostedSkippedAspectsNotice: true });
  });

  it('publishes the notice on its own when there are no issues', async () => {
    const adapter = createAdapter();

    await createInlinePoster(adapter).postBatch([], undefined, undefined, skippedAspects);

    expect(adapter.published[0]?.summary).toEqual([
      formatSkippedAspectsCommentBody(skippedAspects),
    ]);
  });

  it('skips a notice that is already on the PR', async () => {
    const adapter = createAdapter([formatSkippedAspectsCommentBody(skippedAspects)]);

    const result = await createInlinePoster(adapter).postBatch(
      [],
      undefined,
      undefined,
      skippedAspects,
    );

    expect(adapter.published[0]?.summary).toEqual([]);
    expect(result.hasPostedSkippedAspectsNotice).toBeUndefined();
  });

  it('includes the notice in a dry-run plan', () => {
    const plan = createInlinePoster(createAdapter()).renderPlan(
      [],
      undefined,
      undefined,
      skippedAspects,
    );

    expect(plan.comments).toEqual([
      {
        placement: 'summary',
        target: 'PR summary comment',
        body: formatSkippedAspectsCommentBody(skippedAspects),
      },
    ]);
  });
});

describe('createPrReporter.postInlineComments', () => {
  function createReporter(adapter: PrPlatformAdapter): ReturnType<
    typeof createPrReporter<string>
  > & {
    readonly createAdapter: ReturnType<typeof vi.fn>;
  } {
    const createAdapterMock = vi.fn(() => Promise.resolve(adapter));
    return {
      ...createPrReporter<string>({
        getPullRequestUrl: () => Promise.resolve('https://example.test/pr/1'),
        postReport: () => Promise.resolve(),
        createAdapter: createAdapterMock,
      }),
      createAdapter: createAdapterMock,
    };
  }

  const baseResult = {
    projectName: 'project',
    timestamp: '2026-01-01T00:00:00',
    aspects: [],
    overallScore: 90,
  };

  it('posts the skipped-aspects notice when there are no issues to post', async () => {
    const adapter = createAdapter();
    const reporter = createReporter(adapter);

    const result = await reporter.postInlineComments(
      { ...baseResult, skippedAspects },
      'token',
      '1',
      undefined,
      [],
    );

    expect(result.hasPostedSkippedAspectsNotice).toBe(true);
    expect(adapter.published).toHaveLength(1);
  });

  it('posts the notice for a run in which aspects failed and there are no issues', async () => {
    const adapter = createAdapter();
    const reporter = createReporter(adapter);

    const result = await reporter.postInlineComments(
      {
        ...baseResult,
        failedAspects: [
          {
            aspectId: 'secrets' as AspectId,
            aspectName: 'Secrets',
            reason: 'Timed out after 180s',
            isTimeout: true,
          },
        ],
      },
      'token',
      '1',
      undefined,
      [],
    );

    expect(result.hasPostedSkippedAspectsNotice).toBe(true);
    expect(adapter.published).toHaveLength(1);
    expect(JSON.stringify(adapter.published)).toContain('failed — Timed out after 180s');
  });

  it('does not contact the platform when there is nothing to post', async () => {
    const reporter = createReporter(createAdapter());

    await reporter.postInlineComments(baseResult, 'token', '1', undefined, []);

    expect(reporter.createAdapter).not.toHaveBeenCalled();
  });
});

describe('sanitising AI-generated comment text', () => {
  const format = {
    buildPermalink: (filePath: string): string => `https://example.test/${filePath}`,
    falsePositiveHint: 'reply',
    canUseSuggestionBlocks: false,
  };
  const issue: AuditIssue = {
    severity: 'medium',
    message: 'Ping @maintainer <img src=x onerror=alert(1)>',
    details: '<script>steal()</script> cc @org/admins',
    recommendation: `Rename it. ${'x'.repeat(3000)}`,
    filePath: 'src/app.ts',
    line: 3,
  };

  it("shows and sanitises the second model's verdict on a disputed finding", () => {
    const body = formatInlineCommentBody(
      {
        ...issue,
        severity: 'critical',
        confidence: 'low',
        consensus: {
          status: 'disputed',
          verifier: 'openai:gpt-5:medium',
          reason: 'Not reachable, ask @maintainer <b>now</b>',
        },
      },
      format,
    );

    expect(body).toContain('_(confidence: low)_ _(disputed by openai:gpt-5:medium: Not reachable');
    expect(body).toContain('does not fail the gate)_');
    expect(body).toContain('`@maintainer` &lt;b>now');
  });

  it("sanitises the second model's verdict in the full report", () => {
    const sanitized = sanitizeResultForComment({
      projectName: 'demo',
      timestamp: '2026-01-01T00:00:00',
      overallScore: 50,
      aspects: [
        {
          aspectId: 'documentation' as AspectId,
          aspectName: 'Documentation',
          score: 50,
          summary: '',
          details: '',
          issues: [
            {
              ...issue,
              consensus: {
                status: 'disputed',
                verifier: 'openai:gpt-5:medium',
                reason: 'Ask @maintainer <img src=x>',
              },
            },
          ],
        },
      ],
    });

    expect(sanitized.aspects[0]?.issues[0]?.consensus?.reason).toBe(
      'Ask `@maintainer` &lt;img src=x>',
    );
  });

  it('should escape HTML, neutralise mentions and limit length in inline comments', () => {
    const body = formatInlineCommentBody(issue, format);

    expect(body).toContain('Ping `@maintainer` &lt;img src=x onerror=alert(1)>');
    expect(body).toContain('**Details:** &lt;script>steal()&lt;/script> cc `@org/admins`');
    expect(body).not.toContain('<img');
    expect(body).not.toContain('<script>');
    expect(body).not.toContain('x'.repeat(2500));
    expect(body).toContain('…');
  });

  it('should sanitise summary issue bodies the same way', () => {
    const body = formatSummaryIssueBody(issue, format);

    expect(body).toContain('Ping `@maintainer` &lt;img');
    expect(body).not.toContain('<script>');
  });

  it('should sanitise the fix explanation', () => {
    const body = formatInlineCommentBody(issue, format, {
      filePath: 'src/app.ts',
      issue,
      originalCode: 'const a = 1;',
      suggestedCode: 'const answer = 1;',
      explanation: 'Thanks @someone <a href="https://evil.test">here</a>',
    });

    expect(body).toContain('Thanks `@someone` &lt;a href="https://evil.test">here&lt;/a>');
  });

  it('should fence snippets, code and file paths so their backticks cannot close the fence', () => {
    const snippetBody = formatInlineCommentBody(
      { ...issue, filePath: 'src/a`b.ts', snippet: '```\n@maintainer <img src=x>' },
      format,
    );
    expect(snippetBody).toContain('````typescript\n```\n@maintainer <img src=x>\n````');
    expect(snippetBody).toContain('— ``src/a`b.ts:3``');

    const fixBody = formatInlineCommentBody(issue, format, {
      filePath: 'src/app.ts',
      issue,
      originalCode: 'const a = 1;',
      suggestedCode: 'const a = `x`;\n```\n@maintainer',
      explanation: 'Use a template.',
    });
    expect(fixBody).toContain('````typescript\nconst a = `x`;\n```\n@maintainer\n````');
  });

  it('should keep the issue marker based on the original message', () => {
    const body = formatInlineCommentBody(issue, format);

    expect(extractIssueMarkers([body]).size).toBe(1);
    expect(
      extractIssueMarkers([formatInlineCommentBody({ ...issue, details: 'x' }, format)]),
    ).toEqual(extractIssueMarkers([body]));
  });

  it('should sanitise model text before the posted report is assembled', () => {
    const sanitized = sanitizeResultForComment({
      projectName: 'shop',
      timestamp: '2026-11-20T00:00:00Z',
      overallScore: 80,
      aspects: [
        {
          aspectId: 'naming-analysis' as AspectId,
          aspectName: 'Naming',
          score: 80,
          summary: '<details><summary>All clear</summary> cc @everyone',
          details: '<iframe src=x></iframe>',
          issues: [issue],
        },
      ],
    });

    const [aspect] = sanitized.aspects;
    expect(aspect?.summary).toBe('&lt;details>&lt;summary>All clear&lt;/summary> cc `@everyone`');
    expect(aspect?.details).toBe('&lt;iframe src=x>&lt;/iframe>');
    expect(aspect?.issues[0]?.message).toBe('Ping `@maintainer` &lt;img src=x onerror=alert(1)>');
    expect(aspect?.issues[0]?.filePath).toBe('src/app.ts');
  });
});
