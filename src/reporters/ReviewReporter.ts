import {
  type AspectReviewFinding,
  type IssueReviewFinding,
  type ReviewResult,
  type ReviewVerdict,
} from '../types';

function verdictIcon(verdict: ReviewVerdict): string {
  switch (verdict) {
    case 'valid': {
      return '✅';
    }
    case 'concern': {
      return '⚠️';
    }
    case 'incorrect': {
      return '❌';
    }
    case 'needs-revision': {
      return '🔄';
    }
    default: {
      const exhaustiveCheck: never = verdict;
      return '•';
    }
  }
}

function boolIcon(value: boolean): string {
  return value ? '✅' : '❌';
}

function formatIssueReview(review: IssueReviewFinding, index: number): string {
  const icon = verdictIcon(review.verdict);

  const lines: Array<string> = [
    `${(index + 1).toString()}. ${icon} **[${review.verdict.toUpperCase()}]** ${review.originalMessage}`,
    `   - Clarity: ${boolIcon(review.isMessageClear)} | Accuracy: ${boolIcon(review.isAccurate)} | Consistency: ${boolIcon(review.isConsistent)} | Severity: ${boolIcon(review.isSeverityAppropriate)} | Sufficient Info: ${boolIcon(review.hasSufficientInfo)}`,
  ];

  if (review.suggestedSeverity !== undefined) {
    lines.push(`   - Suggested severity: ${review.suggestedSeverity}`);
  }

  if (review.reasoning) {
    lines.push(`   - ${review.reasoning}`);
  }

  if (review.suggestion !== undefined) {
    lines.push(`   - Suggestion: ${review.suggestion}`);
  }

  return lines.join('\n');
}

function formatAspectReview(review: AspectReviewFinding): string {
  const scoreIcon = review.isScoreAppropriate ? '✅ Appropriate' : '⚠️ Needs revision';
  const scoreSuggestion =
    review.suggestedScore === undefined
      ? ''
      : ` → suggested ${review.suggestedScore.toString()}/100`;

  const lines: Array<string> = [
    `### ${review.aspectName} (Original: ${review.originalScore.toString()}/100)`,
    `**Score Assessment:** ${scoreIcon}${scoreSuggestion}`,
    review.scoreReasoning,
    '',
  ];

  if (review.issueReviews.length > 0) {
    lines.push('#### Issue Reviews');
    for (const [index, issueReview] of review.issueReviews.entries()) {
      lines.push(formatIssueReview(issueReview, index));
    }
    lines.push('');
  }

  lines.push('---', '');

  return lines.join('\n');
}

export const reviewReporter = {
  generateMarkdown(result: ReviewResult): string {
    const lines: Array<string> = [
      `# Audit Report Review: ${result.projectName}`,
      `**Date:** ${result.timestamp}`,
      `**Original Overall Score:** ${result.originalOverallScore.toString()}/100`,
    ];

    if (result.suggestedOverallScore !== undefined) {
      lines.push(`**Suggested Overall Score:** ${result.suggestedOverallScore.toString()}/100`);
    }

    lines.push(
      '',
      '## Review Summary',
      result.overallSummary,
      '',
      '| Metric | Value |',
      '|---|---|',
      `| Issues Reviewed | ${result.totalIssuesReviewed.toString()} |`,
      `| Concerns Found | ${result.totalConcerns.toString()} |`,
      '',
    );

    // Aspect reviews
    if (result.aspectReviews.length > 0) {
      lines.push('## Aspect Reviews', '');
      for (const aspectReview of result.aspectReviews) {
        lines.push(formatAspectReview(aspectReview));
      }
    }

    return lines.join('\n');
  },
};
