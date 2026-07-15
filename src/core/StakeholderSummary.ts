import { type AiService } from '../services/AiService';
import { type AuditResult, type Severity, type StakeholderSummaryResult } from '../types';
import { parseAiResponse } from '../utils/aiResponseParser';

const systemPrompt = `You are a technology advisor explaining the results of an automated code quality audit to non-technical stakeholders such as managers and product owners.
Use plain business language: no jargon, no tool names, no file paths. Focus on what the results mean for the product, its users and the team, and on what decisions or investments are needed.
Output ONLY valid JSON with no trailing commas.`;

const maxTopIssues = 10;
const severityOrder: ReadonlyArray<Severity> = ['critical', 'high', 'medium', 'low', 'info'];

// The AI response is unvalidated JSON, so every field is unknown until checked.
interface AiStakeholderSummaryResponse {
  readonly headline?: unknown;
  readonly summary?: unknown;
  readonly keyRisks?: unknown;
  readonly recommendedActions?: unknown;
}

function severityRank(severity: Severity): number {
  const index = severityOrder.indexOf(severity);
  return index === -1 ? severityOrder.length : index;
}

function countIssuesBySeverity(result: AuditResult): Partial<Record<Severity, number>> {
  const counts: Partial<Record<Severity, number>> = {};
  for (const aspect of result.aspects) {
    for (const issue of aspect.issues) {
      counts[issue.severity] = (counts[issue.severity] ?? 0) + 1;
    }
  }
  return counts;
}

function buildStakeholderSummaryPrompt(result: AuditResult): string {
  const topIssues = result.aspects
    .flatMap((aspect) =>
      aspect.issues.map((issue) => ({
        severity: issue.severity,
        message: issue.message,
        area: aspect.aspectName,
      })),
    )
    .toSorted((a, b) => severityRank(a.severity) - severityRank(b.severity))
    .slice(0, maxTopIssues);

  const auditData = {
    projectName: result.projectName,
    overallScore: result.overallScore,
    productionReadiness: result.productionReadiness,
    aspects: result.aspects.map((aspect) => ({
      name: aspect.aspectName,
      score: aspect.score,
      issueCount: aspect.issues.length,
    })),
    issueCountsBySeverity: countIssuesBySeverity(result),
    topIssues,
  };

  return `Explain the following code audit result to non-technical stakeholders.

Audit data:
${JSON.stringify(auditData, undefined, 2)}

Write for a reader without a technical background:
1. A one-sentence headline verdict on the technical health of the project.
2. A short summary (3-5 sentences) explaining why the project scored ${result.overallScore.toString()}/100 and what that means for the business.
3. The key risks in business terms (impact on users, delivery speed, security or costs). Leave the list empty if there are no meaningful risks.
4. Recommended actions in order of priority, phrased as decisions or investments rather than code changes.

Output a JSON object with this format:
{
  "headline": "<one sentence>",
  "summary": "<3-5 sentences in plain language>",
  "keyRisks": ["<risk in business terms>"],
  "recommendedActions": ["<action in order of priority>"]
}`;
}

function toTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function toCleanStringArray(values: unknown): ReadonlyArray<string> {
  if (!Array.isArray(values)) {
    return [];
  }
  return values
    .filter((value): value is string => typeof value === 'string')
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
}

export async function generateStakeholderSummary(
  result: AuditResult,
  aiService: AiService,
): Promise<StakeholderSummaryResult> {
  const prompt = buildStakeholderSummaryPrompt(result);
  const response = await aiService.generate(prompt, systemPrompt);
  const parsed = parseAiResponse<AiStakeholderSummaryResponse>(response);

  const headline = toTrimmedString(parsed.headline);
  const summary = toTrimmedString(parsed.summary);
  if (headline === '' && summary === '') {
    throw new Error('AI response did not contain a stakeholder summary.');
  }

  return {
    projectName: result.projectName,
    timestamp: new Date().toISOString(),
    overallScore: result.overallScore,
    headline,
    summary,
    keyRisks: toCleanStringArray(parsed.keyRisks),
    recommendedActions: toCleanStringArray(parsed.recommendedActions),
  };
}

export function formatStakeholderSummaryAsMarkdown(summary: StakeholderSummaryResult): string {
  const lines: Array<string> = [
    `# Stakeholder Summary: ${summary.projectName}`,
    '',
    `> Generated: ${summary.timestamp}`,
    `> Overall Score: ${summary.overallScore.toString()}/100`,
    '',
  ];

  if (summary.headline !== '') {
    lines.push(`**${summary.headline}**`, '');
  }

  if (summary.summary !== '') {
    lines.push(summary.summary, '');
  }

  if (summary.keyRisks.length > 0) {
    lines.push('## Key Risks', '');
    for (const risk of summary.keyRisks) {
      lines.push(`- ${risk}`);
    }
    lines.push('');
  }

  if (summary.recommendedActions.length > 0) {
    lines.push('## Recommended Actions', '');
    for (const [index, action] of summary.recommendedActions.entries()) {
      lines.push(`${(index + 1).toString()}. ${action}`);
    }
    lines.push('');
  }

  return lines.join('\n');
}

export const stakeholderSummarizer = {
  generateStakeholderSummary,
  formatStakeholderSummaryAsMarkdown,
  /** Visible for testing */
  buildStakeholderSummaryPrompt,
};
