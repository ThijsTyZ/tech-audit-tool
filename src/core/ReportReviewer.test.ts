import { describe, expect, it, vi } from 'vitest';

import { reviewReporter } from '../reporters/ReviewReporter';
import { type AiService } from '../services/AiService';
import { type AspectId, type AuditResult } from '../types';
import { type AiBatchResponse, type AiSummaryResponse, reportReviewer } from './ReportReviewer';

function createMockAiService(responses: ReadonlyArray<string>): AiService {
  let callIndex = 0;
  return {
    generate: vi.fn(async (): Promise<string> => {
      const response = responses[callIndex] ?? '{}';
      callIndex += 1;
      return response;
    }),
    setModel: vi.fn(),
    setEffort: vi.fn(),
    getAvailableModels: vi.fn(async () => []),
  };
}

const sampleAuditResult: AuditResult = {
  projectName: 'test-project',
  timestamp: '2024-01-15T10:30:00.000Z',
  overallScore: 75,
  aspects: [
    {
      aspectId: 'code-quality' as AspectId,
      aspectName: 'Code Quality',
      score: 80,
      summary: 'Code quality is generally good.',
      details: 'The codebase follows most best practices.',
      issues: [
        {
          severity: 'high',
          message: 'Function complexity exceeds threshold',
          filePath: 'src/utils/parser.ts',
          line: 42,
        },
        {
          severity: 'medium',
          message: 'Missing error handling',
        },
      ],
    },
    {
      aspectId: 'security' as AspectId,
      aspectName: 'Security',
      score: 90,
      summary: 'No critical security issues.',
      details: '',
      issues: [
        {
          severity: 'low',
          message: 'Dependency has known vulnerability',
        },
      ],
    },
  ],
};

describe('reportReviewer', () => {
  it('should return a ReviewResult with correct project name', async () => {
    const batchResponse: AiBatchResponse = {
      aspectReviews: [
        {
          aspectName: 'Code Quality',
          isScoreAppropriate: true,
          scoreReasoning: 'Score is appropriate.',
          issueReviews: [
            {
              issueIndex: 0,
              isMessageClear: true,
              isAccurate: true,
              isConsistent: true,
              isSeverityAppropriate: true,
              hasSufficientInfo: true,
              verdict: 'valid',
              reasoning: 'Good finding.',
            },
            {
              issueIndex: 1,
              isMessageClear: true,
              isAccurate: true,
              isConsistent: true,
              isSeverityAppropriate: false,
              hasSufficientInfo: false,
              verdict: 'concern',
              suggestedSeverity: 'low',
              reasoning: 'Severity seems too high.',
              suggestion: 'Consider lowering severity.',
            },
          ],
          overallVerdict: 'valid',
        },
        {
          aspectName: 'Security',
          isScoreAppropriate: true,
          scoreReasoning: 'Score is fine.',
          issueReviews: [
            {
              issueIndex: 0,
              isMessageClear: true,
              isAccurate: true,
              isConsistent: true,
              isSeverityAppropriate: true,
              hasSufficientInfo: true,
              verdict: 'valid',
              reasoning: 'Correct finding.',
            },
          ],
          overallVerdict: 'valid',
        },
      ],
    };

    const summaryResponse: AiSummaryResponse = {
      overallSummary: 'The audit report is generally accurate.',
      suggestedOverallScore: 78,
    };

    const aiService = createMockAiService([
      JSON.stringify(batchResponse),
      JSON.stringify(summaryResponse),
    ]);

    const result = await reportReviewer.review(sampleAuditResult, aiService);

    expect(result.projectName).toBe('test-project');
    expect(result.originalOverallScore).toBe(75);
    expect(result.suggestedOverallScore).toBe(78);
    expect(result.overallSummary).toBe('The audit report is generally accurate.');
  });

  it('should review all aspects and issues', async () => {
    const batchResponse: AiBatchResponse = {
      aspectReviews: [
        {
          aspectName: 'Code Quality',
          isScoreAppropriate: true,
          scoreReasoning: 'Good.',
          issueReviews: [
            {
              issueIndex: 0,
              isMessageClear: true,
              isAccurate: true,
              isConsistent: true,
              isSeverityAppropriate: true,
              hasSufficientInfo: true,
              verdict: 'valid',
              reasoning: 'OK.',
            },
            {
              issueIndex: 1,
              isMessageClear: true,
              isAccurate: true,
              isConsistent: true,
              isSeverityAppropriate: true,
              hasSufficientInfo: true,
              verdict: 'valid',
              reasoning: 'OK.',
            },
          ],
          overallVerdict: 'valid',
        },
        {
          aspectName: 'Security',
          isScoreAppropriate: true,
          scoreReasoning: 'Good.',
          issueReviews: [
            {
              issueIndex: 0,
              isMessageClear: true,
              isAccurate: true,
              isConsistent: true,
              isSeverityAppropriate: true,
              hasSufficientInfo: true,
              verdict: 'valid',
              reasoning: 'OK.',
            },
          ],
          overallVerdict: 'valid',
        },
      ],
    };

    const summaryResponse: AiSummaryResponse = {
      overallSummary: 'Report looks good.',
    };

    const aiService = createMockAiService([
      JSON.stringify(batchResponse),
      JSON.stringify(summaryResponse),
    ]);

    const result = await reportReviewer.review(sampleAuditResult, aiService);

    expect(result.aspectReviews).toHaveLength(2);
    expect(result.totalIssuesReviewed).toBe(3);
    expect(result.totalConcerns).toBe(0);
  });

  it('should count concerns correctly', async () => {
    const batchResponse: AiBatchResponse = {
      aspectReviews: [
        {
          aspectName: 'Code Quality',
          isScoreAppropriate: false,
          suggestedScore: 60,
          scoreReasoning: 'Score too high.',
          issueReviews: [
            {
              issueIndex: 0,
              isMessageClear: false,
              isAccurate: true,
              isConsistent: true,
              isSeverityAppropriate: true,
              hasSufficientInfo: true,
              verdict: 'concern',
              reasoning: 'Message is unclear.',
            },
            {
              issueIndex: 1,
              isMessageClear: true,
              isAccurate: false,
              isConsistent: true,
              isSeverityAppropriate: true,
              hasSufficientInfo: true,
              verdict: 'incorrect',
              reasoning: 'This is a false positive.',
            },
          ],
          overallVerdict: 'needs-revision',
        },
        {
          aspectName: 'Security',
          isScoreAppropriate: true,
          scoreReasoning: 'Fine.',
          issueReviews: [
            {
              issueIndex: 0,
              isMessageClear: true,
              isAccurate: true,
              isConsistent: true,
              isSeverityAppropriate: true,
              hasSufficientInfo: true,
              verdict: 'valid',
              reasoning: 'OK.',
            },
          ],
          overallVerdict: 'valid',
        },
      ],
    };

    const summaryResponse: AiSummaryResponse = {
      overallSummary: 'Some issues found.',
    };

    const aiService = createMockAiService([
      JSON.stringify(batchResponse),
      JSON.stringify(summaryResponse),
    ]);

    const result = await reportReviewer.review(sampleAuditResult, aiService);

    expect(result.totalConcerns).toBe(2);
    expect(result.aspectReviews[0]?.isScoreAppropriate).toBe(false);
    expect(result.aspectReviews[0]?.suggestedScore).toBe(60);
  });

  it('should handle AI failure gracefully', async () => {
    const aiService: AiService = {
      generate: vi.fn(async (): Promise<string> => {
        throw new Error('AI service unavailable');
      }),
      setModel: vi.fn(),
      setEffort: vi.fn(),
      getAvailableModels: vi.fn(async () => []),
    };

    const result = await reportReviewer.review(sampleAuditResult, aiService);

    expect(result.projectName).toBe('test-project');
    expect(result.aspectReviews).toHaveLength(2);
    // All aspects should get error findings
    for (const review of result.aspectReviews) {
      expect(review.isScoreAppropriate).toBe(true);
      expect(review.issueReviews).toHaveLength(0);
      expect(review.overallVerdict).toBe('valid');
    }
  });

  it('should call aiService.generate with correct number of calls', async () => {
    const batchResponse: AiBatchResponse = {
      aspectReviews: [
        {
          aspectName: 'Code Quality',
          isScoreAppropriate: true,
          scoreReasoning: 'OK.',
          issueReviews: [],
          overallVerdict: 'valid',
        },
        {
          aspectName: 'Security',
          isScoreAppropriate: true,
          scoreReasoning: 'OK.',
          issueReviews: [],
          overallVerdict: 'valid',
        },
      ],
    };

    const summaryResponse: AiSummaryResponse = {
      overallSummary: 'Good.',
    };

    const aiService = createMockAiService([
      JSON.stringify(batchResponse),
      JSON.stringify(summaryResponse),
    ]);

    await reportReviewer.review(sampleAuditResult, aiService);

    // 1 batch call (2 aspects, batch size is 2) + 1 summary call = 2 total
    expect(aiService.generate).toHaveBeenCalledTimes(2);
  });

  it('should include original messages in issue reviews', async () => {
    const batchResponse: AiBatchResponse = {
      aspectReviews: [
        {
          aspectName: 'Code Quality',
          isScoreAppropriate: true,
          scoreReasoning: 'OK.',
          issueReviews: [
            {
              issueIndex: 0,
              isMessageClear: true,
              isAccurate: true,
              isConsistent: true,
              isSeverityAppropriate: true,
              hasSufficientInfo: true,
              verdict: 'valid',
              reasoning: 'Good.',
            },
          ],
          overallVerdict: 'valid',
        },
        {
          aspectName: 'Security',
          isScoreAppropriate: true,
          scoreReasoning: 'OK.',
          issueReviews: [],
          overallVerdict: 'valid',
        },
      ],
    };

    const summaryResponse: AiSummaryResponse = { overallSummary: 'OK.' };

    const aiService = createMockAiService([
      JSON.stringify(batchResponse),
      JSON.stringify(summaryResponse),
    ]);

    const result = await reportReviewer.review(sampleAuditResult, aiService);

    const firstIssueReview = result.aspectReviews[0]?.issueReviews[0];
    expect(firstIssueReview?.originalMessage).toBe('Function complexity exceeds threshold');
    expect(firstIssueReview?.aspectId).toBe('code-quality');
  });

  it('treats JSON null from the AI as an absent suggestion and stays renderable', async () => {
    // The model emits `null` (not omission) for "no suggestion" fields; these
    // must not reach the ReviewResult as null or the Markdown reporter throws
    // on `.toString()`.
    const batchResponse = {
      aspectReviews: [
        {
          aspectName: 'Code Quality',
          isScoreAppropriate: true,
          suggestedScore: null,
          scoreReasoning: null,
          issueReviews: [
            {
              issueIndex: 0,
              verdict: 'valid',
              suggestedSeverity: null,
              reasoning: null,
              suggestion: null,
            },
          ],
          overallVerdict: 'valid',
        },
        {
          aspectName: 'Security',
          isScoreAppropriate: true,
          scoreReasoning: 'OK.',
          issueReviews: [],
          overallVerdict: 'valid',
        },
      ],
    };
    const summaryResponse = { overallSummary: null, suggestedOverallScore: null };

    const aiService = createMockAiService([
      JSON.stringify(batchResponse),
      JSON.stringify(summaryResponse),
    ]);

    const result = await reportReviewer.review(sampleAuditResult, aiService);

    expect(result.aspectReviews[0]?.suggestedScore).toBeUndefined();
    expect(result.aspectReviews[0]?.scoreReasoning).toBe('');
    expect(result.aspectReviews[0]?.issueReviews[0]?.suggestion).toBeUndefined();
    expect(result.aspectReviews[0]?.issueReviews[0]?.suggestedSeverity).toBeUndefined();
    expect(result.aspectReviews[0]?.issueReviews[0]?.reasoning).toBe('');
    expect(result.suggestedOverallScore).toBeUndefined();
    expect(result.overallSummary).toBe('Review completed.');
    expect(() => reviewReporter.generateMarkdown(result)).not.toThrow();
  });
});
