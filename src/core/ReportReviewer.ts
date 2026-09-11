import { type AiService } from '../services/AiService';
import {
  type AspectResult,
  type AspectReviewFinding,
  type AuditResult,
  type IssueReviewFinding,
  type ReviewResult,
  type ReviewVerdict,
  type Severity,
} from '../types';
import { parseAiResponse } from '../utils/aiResponseParser';

const systemPrompt = `You are a senior developer and tech lead reviewing an automated code audit report.
Your job is to validate the quality, accuracy, and consistency of each finding.
Be critical but constructive. Output ONLY valid JSON with no trailing commas.`;

const batchSize = 2;
const delayBetweenBatchesMs = 2000;
const maxDetailsLength = 500;
const maxSnippetLength = 200;

function truncate(value: string | undefined, maxLength: number): string | undefined {
  if (value === undefined) return undefined;
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength)}…`;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

interface AiIssueReview {
  readonly issueIndex: number;
  readonly isMessageClear?: boolean;
  readonly isAccurate?: boolean;
  readonly isConsistent?: boolean;
  readonly isSeverityAppropriate?: boolean;
  readonly hasSufficientInfo?: boolean;
  readonly verdict?: string;
  readonly suggestedSeverity?: string;
  readonly reasoning?: string;
  readonly suggestion?: string;
}

interface AiAspectReview {
  readonly aspectName?: string;
  readonly isScoreAppropriate?: boolean;
  readonly suggestedScore?: number;
  readonly scoreReasoning?: string;
  readonly issueReviews?: ReadonlyArray<AiIssueReview>;
  readonly overallVerdict?: string;
}

interface AiBatchResponse {
  readonly aspectReviews?: ReadonlyArray<AiAspectReview>;
}

interface AiSummaryResponse {
  readonly overallSummary?: string;
  readonly suggestedOverallScore?: number;
}

const validVerdicts = new Set<string>(['valid', 'concern', 'incorrect', 'needs-revision']);
const validSeverities = new Set<string>(['info', 'low', 'medium', 'high', 'critical']);

function toVerdict(value: string | undefined): ReviewVerdict {
  const normalized = (value ?? 'valid').toLowerCase();
  return validVerdicts.has(normalized) ? (normalized as ReviewVerdict) : 'valid';
}

function toSeverity(value: string | null | undefined): Severity | undefined {
  if (value === undefined || value === null) return undefined;
  const normalized = value.toLowerCase();
  return validSeverities.has(normalized) ? (normalized as Severity) : undefined;
}

/** The AI often emits JSON `null` for "no suggestion"; treat it as absent. */
function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/** The AI often emits JSON `null` or `""` for "no suggestion"; treat it as absent. */
function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function buildBatchPrompt(aspects: ReadonlyArray<AspectResult>): string {
  const aspectData = aspects.map((aspect, index) => ({
    index,
    aspectName: aspect.aspectName,
    score: aspect.score,
    summary: aspect.summary,
    details: truncate(aspect.details, maxDetailsLength),
    issues: aspect.issues.map((issue, issueIndex) => ({
      issueIndex,
      severity: issue.severity,
      message: issue.message,
      filePath: issue.filePath,
      line: issue.line,
      snippet: truncate(issue.snippet, maxSnippetLength),
      details: truncate(issue.details, maxDetailsLength),
      recommendation: issue.recommendation,
    })),
  }));

  return `Review the following audit aspect results and evaluate each finding for quality and accuracy.

Aspect Data:
${JSON.stringify(aspectData)}

For each aspect, evaluate:
1. Is the score (0-100) appropriate given the issues found?
2. For each issue:
   - Is the message clear and understandable?
   - Does the finding seem accurate (not a false positive)?
   - Is the severity level appropriate?
   - Is there sufficient information to act on it?
   - Is it consistent with other findings?

Output a JSON object with this format:
{
  "aspectReviews": [
    {
      "aspectName": "<name>",
      "isScoreAppropriate": true/false,
      "suggestedScore": <number, only if score is inappropriate>,
      "scoreReasoning": "<why the score is or isn't appropriate>",
      "issueReviews": [
        {
          "issueIndex": <number>,
          "isMessageClear": true/false,
          "isAccurate": true/false,
          "isConsistent": true/false,
          "isSeverityAppropriate": true/false,
          "hasSufficientInfo": true/false,
          "verdict": "valid|concern|incorrect|needs-revision",
          "suggestedSeverity": "<only if severity is inappropriate>",
          "reasoning": "<brief explanation>",
          "suggestion": "<improvement suggestion, if any>"
        }
      ],
      "overallVerdict": "valid|concern|incorrect|needs-revision"
    }
  ]
}`;
}

function buildSummaryPrompt(
  auditResult: AuditResult,
  aspectReviews: ReadonlyArray<AspectReviewFinding>,
): string {
  const reviewSummary = aspectReviews.map((review) => ({
    aspectName: review.aspectName,
    originalScore: review.originalScore,
    isScoreAppropriate: review.isScoreAppropriate,
    suggestedScore: review.suggestedScore,
    overallVerdict: review.overallVerdict,
    totalIssues: review.issueReviews.length,
    concerns: review.issueReviews.filter((ir) => ir.verdict !== 'valid').length,
  }));

  return `Based on the following review of an audit report, provide an overall summary and suggested overall score.

Original Overall Score: ${auditResult.overallScore.toString()}/100
Project: ${auditResult.projectName}

Aspect Review Summary:
${JSON.stringify(reviewSummary, undefined, 2)}

Output a JSON object:
{
  "overallSummary": "<2-4 sentence summary of the audit report quality>",
  "suggestedOverallScore": <number, only if the overall score should change>
}`;
}

function mapAiReviewToFinding(aiReview: AiAspectReview, aspect: AspectResult): AspectReviewFinding {
  const issueReviews: ReadonlyArray<IssueReviewFinding> = (aiReview.issueReviews ?? []).map(
    (issueReview) => {
      const originalIssue = aspect.issues[issueReview.issueIndex];
      const suggestedSeverity = toSeverity(issueReview.suggestedSeverity);
      const suggestion = optionalString(issueReview.suggestion);
      return {
        aspectId: aspect.aspectId,
        issueIndex: issueReview.issueIndex,
        originalMessage: originalIssue?.message ?? '',
        isMessageClear: issueReview.isMessageClear ?? true,
        isAccurate: issueReview.isAccurate ?? true,
        isConsistent: issueReview.isConsistent ?? true,
        isSeverityAppropriate: issueReview.isSeverityAppropriate ?? true,
        hasSufficientInfo: issueReview.hasSufficientInfo ?? true,
        verdict: toVerdict(issueReview.verdict),
        ...(suggestedSeverity === undefined ? {} : { suggestedSeverity }),
        reasoning: optionalString(issueReview.reasoning) ?? '',
        ...(suggestion === undefined ? {} : { suggestion }),
      };
    },
  );

  const suggestedScore = optionalNumber(aiReview.suggestedScore);
  return {
    aspectId: aspect.aspectId,
    aspectName: aspect.aspectName,
    originalScore: aspect.score,
    isScoreAppropriate: aiReview.isScoreAppropriate ?? true,
    ...(suggestedScore === undefined ? {} : { suggestedScore }),
    scoreReasoning: optionalString(aiReview.scoreReasoning) ?? '',
    issueReviews,
    overallVerdict: toVerdict(aiReview.overallVerdict),
  };
}

function createErrorFinding(aspect: AspectResult): AspectReviewFinding {
  return {
    aspectId: aspect.aspectId,
    aspectName: aspect.aspectName,
    originalScore: aspect.score,
    isScoreAppropriate: true,
    scoreReasoning: 'Could not review — AI analysis failed for this batch.',
    issueReviews: [],
    overallVerdict: 'valid',
  };
}

export async function processBatch(
  batch: ReadonlyArray<AspectResult>,
  aiService: AiService,
): Promise<ReadonlyArray<AspectReviewFinding>> {
  try {
    const prompt = buildBatchPrompt(batch);
    const response = await aiService.generate(prompt, systemPrompt);
    const parsed = parseAiResponse<AiBatchResponse>(response);

    return batch.map((aspect, index) => {
      const aiReview = (parsed.aspectReviews ?? [])[index];
      return aiReview ? mapAiReviewToFinding(aiReview, aspect) : createErrorFinding(aspect);
    });
  } catch (error) {
    console.error('Report review batch failed:', error);
    return batch.map((aspect) => createErrorFinding(aspect));
  }
}

async function generateSummary(
  auditResult: AuditResult,
  allAspectReviews: ReadonlyArray<AspectReviewFinding>,
  aiService: AiService,
): Promise<{
  readonly overallSummary: string;
  readonly suggestedOverallScore: number | undefined;
}> {
  try {
    const summaryPrompt = buildSummaryPrompt(auditResult, allAspectReviews);
    const summaryResponse = await aiService.generate(summaryPrompt, systemPrompt);
    const summaryParsed = parseAiResponse<AiSummaryResponse>(summaryResponse);
    return {
      overallSummary: optionalString(summaryParsed.overallSummary) ?? 'Review completed.',
      suggestedOverallScore: optionalNumber(summaryParsed.suggestedOverallScore),
    };
  } catch (error) {
    console.error('Report review summary failed:', error);
    return { overallSummary: 'Review completed.', suggestedOverallScore: undefined };
  }
}

export const reportReviewer = {
  async review(auditResult: AuditResult, aiService: AiService): Promise<ReviewResult> {
    const aspects = auditResult.aspects;
    const allAspectReviews: Array<AspectReviewFinding> = [];

    for (let batchStart = 0; batchStart < aspects.length; batchStart += batchSize) {
      if (batchStart > 0) {
        await delay(delayBetweenBatchesMs);
      }

      const batch = aspects.slice(batchStart, batchStart + batchSize);
      const batchResults = await processBatch(batch, aiService);
      allAspectReviews.push(...batchResults);
    }

    const { overallSummary, suggestedOverallScore } = await generateSummary(
      auditResult,
      allAspectReviews,
      aiService,
    );

    const totalIssuesReviewed = allAspectReviews.reduce(
      (sum, review) => sum + review.issueReviews.length,
      0,
    );
    const totalConcerns = allAspectReviews.reduce(
      (sum, review) => sum + review.issueReviews.filter((ir) => ir.verdict !== 'valid').length,
      0,
    );

    return {
      projectName: auditResult.projectName,
      timestamp: new Date().toISOString(),
      originalOverallScore: auditResult.overallScore,
      ...(suggestedOverallScore === undefined ? {} : { suggestedOverallScore }),
      aspectReviews: allAspectReviews,
      overallSummary,
      totalIssuesReviewed,
      totalConcerns,
    };
  },

  /** Visible for testing */
  buildBatchPrompt,
  buildSummaryPrompt,
};

// Re-export for testing
export type { AiBatchResponse, AiSummaryResponse };
