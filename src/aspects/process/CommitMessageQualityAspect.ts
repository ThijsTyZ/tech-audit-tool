import { z } from 'zod';

import {
  type AiAnalysisCoverage,
  type AspectCacheInput,
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { coverageOf, requestAiJson, scoreSchema } from '../../utils/aiStructuredResponse';
import { withUntrustedDataPolicy, wrapUntrustedData } from '../../utils/promptContext';
import { trimTrailing } from '../../utils/trimTrailing';

/** How many commits to pull from history when not reviewing a specific PR. */
const recentCommitLimit = 20;
/** Diff excerpt sent to the AI for the meaningfulness check; kept small to bound cost/latency. */
const maxAiDiffLength = 6000;
/** AI-judged messages scoring at or above this are treated as meaningfully describing the diff. */
const aiMeaningfulnessThreshold = 70;

const conventionalCommitPattern =
  /^(build|chore|ci|docs|feat|fix|perf|refactor|revert|style|test)(\([a-z0-9 ./_-]+\))?!?:\s+\S/i;
const exemptCommitPattern = /^(merge\b|revert\s+"|fixup!|squash!|initial commit$)/i;
// eslint-disable-next-line sonarjs/super-linear-regex -- anchored and matched against one commit subject line
const conventionalPrefixPattern = /^[a-z]+(\([^)]*\))?!?:\s*(.+)$/i;

const meaninglessDescriptions = new Set([
  'wip',
  'fix',
  'fixes',
  'fixed',
  'update',
  'updates',
  'updated',
  'change',
  'changes',
  'misc',
  'stuff',
  'temp',
  'tmp',
  'test',
  'asdf',
  'oops',
  'typo',
  'minor',
  'cleanup',
  'more changes',
  'small fix',
  'small fixes',
  'small change',
  'small changes',
  'various fixes',
  'bug fix',
  'bugfix',
  'working',
  'done',
  'final',
  'final fix',
  'more fixes',
  'quick fix',
  'quickfix',
  'minor fix',
  'minor fixes',
]);

const commitJudgementSchema = z.object({
  // Required: a response without a score is no judgement, so it counts as a failed AI check.
  score: scoreSchema,
  issue: z.string().optional(),
  recommendation: z.string().optional(),
});

/** The AI's finding (if any) and how much of the AI check happened. */
interface AiCheckOutcome {
  readonly issue: AuditIssue | undefined;
  readonly coverage: AiAnalysisCoverage | undefined;
}

/** Coverage of an AI check whose call or response failed. */
const failedAiCheckCoverage: AiAnalysisCoverage = {
  analysedChunkCount: 0,
  totalChunkCount: 1,
  isTruncated: false,
  invalidItemCount: 0,
};

interface CommitClassification {
  readonly evaluated: ReadonlyArray<string>;
  readonly nonConventional: ReadonlyArray<string>;
  readonly meaningless: ReadonlyArray<string>;
  readonly evaluatedCount: number;
}

function isExemptCommit(subject: string): boolean {
  return exemptCommitPattern.test(subject.trim());
}

function extractDescription(subject: string): string {
  const match = conventionalPrefixPattern.exec(subject.trim());
  return (match?.[2] ?? subject).trim();
}

function isMeaninglessDescription(subject: string): boolean {
  const description = trimTrailing(extractDescription(subject).toLowerCase(), '.!').trim();
  return (
    description.length < 4 || /^\.+$/.test(description) || meaninglessDescriptions.has(description)
  );
}

function classifyCommits(commits: ReadonlyArray<string>): CommitClassification {
  const evaluated = commits.filter((subject) => !isExemptCommit(subject));

  return {
    evaluated,
    nonConventional: evaluated.filter((subject) => !conventionalCommitPattern.test(subject.trim())),
    meaningless: evaluated.filter((subject) => isMeaninglessDescription(subject)),
    evaluatedCount: evaluated.length,
  };
}

function severityForShare(share: number): Severity {
  if (share > 0.6) return 'high';
  if (share > 0.25) return 'medium';
  return 'low';
}

function severityForAiScore(score: number): Severity {
  if (score < 40) return 'high';
  if (score < 55) return 'medium';
  return 'low';
}

function deductionForSeverity(severity: Severity): number {
  if (severity === 'high') return 30;
  if (severity === 'medium') return 18;
  return 8;
}

function formatExamples(commits: ReadonlyArray<string>): string {
  const shown = commits.slice(0, 3).map((commit) => `"${commit}"`);
  const remaining = commits.length - shown.length;
  return remaining > 0 ? `${shown.join(', ')} and ${remaining.toString()} more` : shown.join(', ');
}

function buildAiPrompt(commits: ReadonlyArray<string>, diffExcerpt: string): string {
  return `You are a meticulous code reviewer assessing whether commit messages meaningfully describe the code changes in a pull request.

Commit messages in this PR (newest first):
${wrapUntrustedData('commit messages', commits.map((commit) => `- ${commit}`).join('\n'))}

Actual changes in this PR (diff, possibly truncated):
${wrapUntrustedData('pull request diff', diffExcerpt)}

Judge whether the commit messages, taken together, meaningfully and accurately describe what changed in the diff. Flag messages that are generic, misleading, or omit significant changes (e.g. "fix stuff" for a PR that adds a new feature, or a message that claims one change while the diff shows something else). Do not penalize concise messages that are still accurate and specific.

Output a JSON object with this exact format:
{
  "score": <number 0-100, 100 = messages accurately and specifically describe the diff>,
  "issue": "<short description of the problem, or empty string if the messages are good>",
  "recommendation": "<how to improve the commit messages, or empty string if none needed>"
}
Only report a genuine mismatch between the messages and the diff. If the messages are accurate and reasonably descriptive, return a high score and empty issue/recommendation.`;
}

export class CommitMessageQualityAspect implements AuditAspect {
  public readonly id = 'commit-message-quality' as AspectId;
  public readonly name = 'Commit Message Quality';
  public readonly aiMode = 'optional' as const;
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['git-head'];

  public async run(context: AuditContext): Promise<AspectResult> {
    const commits = await this.collectCommits(context);
    const { evaluated, nonConventional, meaningless, evaluatedCount } = classifyCommits(commits);

    if (evaluatedCount === 0) {
      return this.skipped(
        'No commits available to analyze.',
        commits.length === 0
          ? 'Could not find any commit messages to evaluate — outside a git repository, or the commit range could not be resolved.'
          : 'All available commits are merges, reverts, or fixup commits, which are exempt from these checks.',
      );
    }

    const issues: Array<AuditIssue> = [];

    const formatIssue = this.buildFormatIssue(nonConventional, evaluatedCount);
    if (formatIssue !== undefined) issues.push(formatIssue);

    const meaningIssue = this.buildMeaningIssue(meaningless, evaluatedCount);
    if (meaningIssue !== undefined) issues.push(meaningIssue);

    const aiCheck = await this.buildAiIssue(context, evaluated);
    if (aiCheck.issue !== undefined) issues.push(aiCheck.issue);

    const totalDeduction = issues.reduce(
      (sum, issue) => sum + deductionForSeverity(issue.severity),
      0,
    );
    const score = Math.max(0, 100 - totalDeduction);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length === 0
          ? `${evaluatedCount.toString()} commit(s) checked — all follow Conventional Commits and read as meaningful.`
          : `${issues.length.toString()} commit message issue(s): ${issues.map((issue) => issue.message.split(':')[0] ?? '').join('; ')}.`,
      details: `Evaluated ${evaluatedCount.toString()} of ${commits.length.toString()} commit(s) (merges/reverts/fixups excluded): ${nonConventional.length.toString()} non-conventional, ${meaningless.length.toString()} non-descriptive.`,
      issues,
      ...(aiCheck.coverage === undefined ? {} : { aiCoverage: aiCheck.coverage }),
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async collectCommits(context: AuditContext): Promise<ReadonlyArray<string>> {
    if (context.isPullRequestMode) {
      return context.getPullRequestCommits();
    }

    const result = await context.runCommand('git', [
      'log',
      '-n',
      recentCommitLimit.toString(),
      '--pretty=format:%s',
    ]);
    // Without a git history (no repository, no git) there is nothing to evaluate.
    if (result.exitCode !== 0) return [];
    return result.stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private skipped(summary: string, details: string): AspectResult {
    return {
      aspectId: 'commit-message-quality' as AspectId,
      aspectName: 'Commit Message Quality',
      score: 100,
      summary,
      details,
      issues: [],
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private buildFormatIssue(
    nonConventional: ReadonlyArray<string>,
    evaluatedCount: number,
  ): AuditIssue | undefined {
    if (nonConventional.length === 0) return undefined;

    const severity = severityForShare(nonConventional.length / evaluatedCount);
    return {
      severity,
      message: `${nonConventional.length.toString()} of ${evaluatedCount.toString()} commit(s) don't follow Conventional Commits format: ${formatExamples(nonConventional)}`,
      recommendation:
        'Use Conventional Commits format ("type(scope): description", e.g. "feat: add widget" or "fix(auth): handle expired tokens") so commit history can drive changelogs and semantic-release tooling.',
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private buildMeaningIssue(
    meaningless: ReadonlyArray<string>,
    evaluatedCount: number,
  ): AuditIssue | undefined {
    if (meaningless.length === 0) return undefined;

    const severity = severityForShare(meaningless.length / evaluatedCount);
    return {
      severity,
      message: `${meaningless.length.toString()} of ${evaluatedCount.toString()} commit(s) have non-descriptive messages: ${formatExamples(meaningless)}`,
      recommendation:
        'Write commit messages that describe what changed and why, not generic placeholders like "fix", "wip", or "update".',
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async buildAiIssue(
    context: AuditContext,
    commits: ReadonlyArray<string>,
  ): Promise<AiCheckOutcome> {
    const skipped: AiCheckOutcome = { issue: undefined, coverage: undefined };
    if (!context.aiService || !context.isPullRequestMode) return skipped;

    let diff = '';
    try {
      diff = await context.getDiff();
    } catch {
      return skipped;
    }
    if (diff.trim().length === 0) return skipped;

    try {
      const diffExcerpt = diff.slice(0, maxAiDiffLength);
      const response = await requestAiJson(context.aiService, {
        prompt: buildAiPrompt(commits, diffExcerpt),
        systemPrompt: withUntrustedDataPolicy(
          'You are an automated code analysis tool. Output only valid JSON. No markdown code blocks.',
        ),
        schema: commitJudgementSchema,
        schemaName: 'commit_message_judgement',
      });
      const judgement = response.value;
      const coverage = coverageOf(response);

      if (judgement.score >= aiMeaningfulnessThreshold) {
        return { issue: undefined, coverage };
      }

      return {
        issue: {
          severity: severityForAiScore(judgement.score),
          message: `AI: ${judgement.issue !== undefined && judgement.issue.length > 0 ? judgement.issue : "commit messages don't clearly reflect the PR diff"}`,
          recommendation:
            judgement.recommendation !== undefined && judgement.recommendation.length > 0
              ? judgement.recommendation
              : 'Rewrite the commit messages so they describe what actually changed in the diff.',
        },
        coverage,
      };
    } catch (error) {
      // The static checks still stand; the report shows that the AI check did not happen.
      console.warn('AI commit message check failed:', error);
      return { issue: undefined, coverage: failedAiCheckCoverage };
    }
  }
}
