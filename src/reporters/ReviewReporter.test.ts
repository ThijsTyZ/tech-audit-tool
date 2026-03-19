import { describe, expect, it } from 'vitest';

import { type AspectId, type ReviewResult } from '../types';
import { reviewReporter } from './ReviewReporter';

const sampleReviewResult: ReviewResult = {
  projectName: 'test-project',
  timestamp: '2024-01-15T10:30:00.000Z',
  originalOverallScore: 75,
  suggestedOverallScore: 78,
  overallSummary: 'The audit report is generally accurate with minor concerns.',
  totalIssuesReviewed: 3,
  totalConcerns: 1,
  aspectReviews: [
    {
      aspectId: 'code-quality' as AspectId,
      aspectName: 'Code Quality',
      originalScore: 80,
      isScoreAppropriate: true,
      scoreReasoning: 'Score reflects the findings well.',
      issueReviews: [
        {
          aspectId: 'code-quality' as AspectId,
          issueIndex: 0,
          originalMessage: 'Function complexity exceeds threshold',
          isMessageClear: true,
          isAccurate: true,
          isConsistent: true,
          isSeverityAppropriate: true,
          hasSufficientInfo: true,
          verdict: 'valid',
          reasoning: 'Good finding with clear context.',
        },
        {
          aspectId: 'code-quality' as AspectId,
          issueIndex: 1,
          originalMessage: 'Missing error handling',
          isMessageClear: true,
          isAccurate: true,
          isConsistent: true,
          isSeverityAppropriate: false,
          hasSufficientInfo: false,
          verdict: 'concern',
          suggestedSeverity: 'low',
          reasoning: 'Severity seems too high for this case.',
          suggestion: 'Consider lowering severity and adding more context.',
        },
      ],
      overallVerdict: 'valid',
    },
    {
      aspectId: 'security' as AspectId,
      aspectName: 'Security',
      originalScore: 90,
      isScoreAppropriate: false,
      suggestedScore: 85,
      scoreReasoning: 'Score should be slightly lower given the vulnerability.',
      issueReviews: [
        {
          aspectId: 'security' as AspectId,
          issueIndex: 0,
          originalMessage: 'Dependency has known vulnerability',
          isMessageClear: true,
          isAccurate: true,
          isConsistent: true,
          isSeverityAppropriate: true,
          hasSufficientInfo: true,
          verdict: 'valid',
          reasoning: 'Correct finding.',
        },
      ],
      overallVerdict: 'concern',
    },
  ],
};

describe('reviewReporter', () => {
  it('should include the project name in the header', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    expect(markdown).toContain('# Audit Report Review: test-project');
  });

  it('should include original and suggested overall scores', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    expect(markdown).toContain('**Original Overall Score:** 75/100');
    expect(markdown).toContain('**Suggested Overall Score:** 78/100');
  });

  it('should not include suggested score when not provided', () => {
    const noSuggestion: ReviewResult = {
      projectName: sampleReviewResult.projectName,
      timestamp: sampleReviewResult.timestamp,
      originalOverallScore: sampleReviewResult.originalOverallScore,
      overallSummary: sampleReviewResult.overallSummary,
      aspectReviews: sampleReviewResult.aspectReviews,
      totalIssuesReviewed: sampleReviewResult.totalIssuesReviewed,
      totalConcerns: sampleReviewResult.totalConcerns,
    };
    const markdown = reviewReporter.generateMarkdown(noSuggestion);
    expect(markdown).not.toContain('Suggested Overall Score');
  });

  it('should include the overall summary', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    expect(markdown).toContain('The audit report is generally accurate with minor concerns.');
  });

  it('should include the metrics table', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    expect(markdown).toContain('| Issues Reviewed | 3 |');
    expect(markdown).toContain('| Concerns Found | 1 |');
  });

  it('should include aspect review sections', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    expect(markdown).toContain('### Code Quality (Original: 80/100)');
    expect(markdown).toContain('### Security (Original: 90/100)');
  });

  it('should show score assessment with appropriate icon', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    // Code Quality has isScoreAppropriate: true
    expect(markdown).toContain('**Score Assessment:** ✅ Appropriate');
    // Security has isScoreAppropriate: false, suggestedScore: 85
    expect(markdown).toContain('**Score Assessment:** ⚠️ Needs revision → suggested 85/100');
  });

  it('should show issue verdict icons', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    expect(markdown).toContain('✅ **[VALID]**');
    expect(markdown).toContain('⚠️ **[CONCERN]**');
  });

  it('should show boolean criteria check icons', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    // The concern issue has isSeverityAppropriate: false and hasSufficientInfo: false
    expect(markdown).toContain('Severity: ❌');
    expect(markdown).toContain('Sufficient Info: ❌');
  });

  it('should include suggested severity when present', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    expect(markdown).toContain('Suggested severity: low');
  });

  it('should include suggestion when present', () => {
    const markdown = reviewReporter.generateMarkdown(sampleReviewResult);
    expect(markdown).toContain('Suggestion: Consider lowering severity and adding more context.');
  });

  it('should handle empty aspect reviews', () => {
    const emptyResult: ReviewResult = {
      ...sampleReviewResult,
      aspectReviews: [],
      totalIssuesReviewed: 0,
      totalConcerns: 0,
    };
    const markdown = reviewReporter.generateMarkdown(emptyResult);
    expect(markdown).toContain('| Issues Reviewed | 0 |');
    expect(markdown).not.toContain('## Aspect Reviews');
  });
});
