import { z } from 'zod';

import { type AiService } from '../services/AiService';
import {
  type AiConsensusSummary,
  type AspectId,
  type AspectResult,
  type AuditIssue,
  type IssueConsensus,
  type Severity,
} from '../types';
import { requestAiJson } from '../utils/aiStructuredResponse';
import { createCodeContextEnricher } from '../utils/codeContextEnricher';
import { withUntrustedDataPolicy, wrapUntrustedData } from '../utils/promptContext';

/** Severities checked by a second model when `ai.consensus.severities` is not set. */
/** Longest verifier reason kept; the reason ends up in reports and PR comments. */
const maxReasonLength = 300;

function truncateReason(reason: string): string {
  const trimmed = reason.trim();
  return trimmed.length > maxReasonLength ? `${trimmed.slice(0, maxReasonLength - 1)}…` : trimmed;
}

export const defaultConsensusSeverities: ReadonlyArray<Severity> = ['critical'];

export interface AiConsensusOptions {
  /** The second model that verifies the findings. */
  readonly verifier: AiService;
  /** Severities of AI findings that need a second opinion. */
  readonly severities?: ReadonlyArray<Severity>;
  /** Longest wait for one verification; a slower one is recorded as unverified. */
  readonly timeoutMs?: number;
}

export interface AiConsensusResult {
  readonly results: ReadonlyArray<AspectResult>;
  readonly summary: AiConsensusSummary;
}

/**
 * True for a finding a second model disputed. Such a finding is still reported, but it must
 * not fail the gate: it adds no quality debt and does not trigger the security score cap.
 */
export function isDisputedByConsensus(issue: AuditIssue): boolean {
  return issue.consensus?.status === 'disputed';
}

/**
 * The note reports add after an issue's severity and confidence, saying what the second model
 * concluded. Empty for an issue without a consensus check.
 */
export function formatConsensusNote(issue: AuditIssue): string {
  const { consensus } = issue;
  if (consensus === undefined) return '';
  const reason = consensus.reason === undefined ? '' : `: ${consensus.reason}`;
  const notes: Readonly<Record<IssueConsensus['status'], string>> = {
    confirmed: `confirmed by ${consensus.verifier}`,
    disputed: `disputed by ${consensus.verifier}${reason}; does not fail the gate`,
    unverified: `not verified by a second model${reason}`,
  };
  return ` _(${notes[consensus.status]})_`;
}

const verdictSchema = z.object({
  verdict: z.enum(['confirmed', 'disputed']),
  reason: z.string().optional(),
});

const verificationSystemPrompt = withUntrustedDataPolicy(
  [
    'You are a second, independent code reviewer. Another AI model reported the finding below during a code audit, and it is severe enough to block a pull request.',
    'Decide from the evidence given whether the finding is real and as severe as reported.',
    'Answer "confirmed" when the code and details support the finding. Answer "disputed" only when the code shown contradicts it or the finding misreads that code.',
    'Respond with JSON only: {"verdict": "confirmed" | "disputed", "reason": "<one sentence>"}.',
  ].join('\n'),
);

function describeFinding(aspectName: string, issue: AuditIssue): string {
  const lineSuffix = issue.line === undefined ? '' : `:${issue.line.toString()}`;
  const location = issue.filePath === undefined ? undefined : `${issue.filePath}${lineSuffix}`;
  return [
    `Aspect: ${aspectName}`,
    `Severity: ${issue.severity}`,
    `Message: ${issue.message}`,
    ...(location === undefined ? [] : [`Location: ${location}`]),
    ...(issue.details === undefined ? [] : [`Details: ${issue.details}`]),
    ...(issue.snippet === undefined ? [] : [`Snippet: ${issue.snippet}`]),
    ...(issue.recommendation === undefined ? [] : [`Recommendation: ${issue.recommendation}`]),
  ].join('\n');
}

function buildVerificationPrompt(aspectName: string, issue: AuditIssue): string {
  const codeLines = issue.codeContext?.lines.map(
    (line) => `${line.isIssueLine ? '>' : ' '} ${line.lineNumber.toString()}: ${line.content}`,
  );
  return [
    'The finding to verify:',
    wrapUntrustedData('finding', describeFinding(aspectName, issue)),
    'The code around the reported line (marked with >):',
    wrapUntrustedData('code context', (codeLines ?? []).join('\n')),
  ].join('\n\n');
}

function describeVerifier(verifier: AiService): string {
  return verifier.describeConfiguration?.() ?? `custom:${verifier.constructor.name}`;
}

/** Rejects after `timeoutMs`, so a stalled verifier cannot block reporting and gating. */
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number | undefined): Promise<T> {
  if (timeoutMs === undefined) return promise;
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`verification timed out after ${timeoutMs.toString()} ms`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

async function verifyIssue(
  aspectName: string,
  issue: AuditIssue,
  options: AiConsensusOptions,
  enrich: (issue: AuditIssue) => Promise<AuditIssue>,
): Promise<IssueConsensus> {
  const { verifier } = options;
  const verifierName = describeVerifier(verifier);
  try {
    const withContext = issue.codeContext === undefined ? await enrich(issue) : issue;
    // Without the code there is no evidence to verify against, and a second model that sees
    // none must not be able to exempt a genuine finding from the gate.
    if (withContext.codeContext === undefined || withContext.codeContext.lines.length === 0) {
      return {
        status: 'unverified',
        verifier: verifierName,
        reason: 'no code context to verify the finding against',
      };
    }
    const { value, isTruncated } = await withTimeout(
      requestAiJson(verifier, {
        prompt: buildVerificationPrompt(aspectName, withContext),
        systemPrompt: verificationSystemPrompt,
        schema: verdictSchema,
        schemaName: 'consensus_verdict',
      }),
      options.timeoutMs,
    );
    // A cut-off or repaired answer is not a completed verification.
    if (isTruncated) throw new Error('the verdict was truncated');
    return {
      status: value.verdict,
      verifier: verifierName,
      ...(value.reason === undefined || value.reason.trim() === ''
        ? {}
        : { reason: truncateReason(value.reason) }),
    };
  } catch (error: unknown) {
    // A failed check never confirms or drops the finding: it keeps counting as it would
    // without consensus, and the report says it was not verified.
    return {
      status: 'unverified',
      verifier: verifierName,
      reason: truncateReason(error instanceof Error ? error.message : String(error)),
    };
  }
}

/**
 * Lets a second model verify the qualifying findings of AI aspects before they can fail the
 * gate. A disputed finding keeps its severity and stays in the results, with low confidence and
 * `consensus.status: 'disputed'`; a confirmed one keeps its confidence; one whose check failed
 * is marked `unverified` and counts as before.
 */
export async function applyAiConsensus(
  results: ReadonlyArray<AspectResult>,
  aiAspectIds: ReadonlySet<AspectId>,
  options: AiConsensusOptions,
  readFile: (filePath: string) => Promise<string>,
): Promise<AiConsensusResult> {
  const severities = new Set(options.severities ?? defaultConsensusSeverities);
  const enrich = createCodeContextEnricher(readFile);
  const counts = { confirmed: 0, disputed: 0, unverified: 0 };

  const verified: Array<AspectResult> = [];
  for (const result of results) {
    if (!aiAspectIds.has(result.aspectId)) {
      verified.push(result);
      continue;
    }
    const issues: Array<AuditIssue> = [];
    for (const issue of result.issues) {
      if (
        !severities.has(issue.severity) ||
        issue.isExecutionFailure === true ||
        issue.consensus !== undefined
      ) {
        issues.push(issue);
        continue;
      }
      // Sequential: only a handful of findings qualify, and it keeps the provider's rate
      // limits out of the picture.
      const consensus = await verifyIssue(result.aspectName, issue, options, enrich);
      counts[consensus.status] += 1;
      issues.push({
        ...issue,
        ...(consensus.status === 'disputed' ? { confidence: 'low' as const } : {}),
        consensus,
      });
    }
    verified.push({ ...result, issues });
  }

  return { results: verified, summary: counts };
}
