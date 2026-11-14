import chalk from 'chalk';

import {
  toUnrunAspects,
  type BatchPostResult,
  type CommentPlacement,
  type InlinePoster,
  type PostPlan,
} from '../reporters/pr/BasePrReporter';
import { type AuditIssue, type AuditResult } from '../types';
import { computeIssueFingerprint } from '../utils/issueFingerprint';

export const severityColor: Readonly<Record<string, (s: string) => string>> = {
  critical: chalk.red.bold,
  high: chalk.red,
  medium: chalk.yellow,
  low: chalk.blue,
  info: chalk.gray,
};

export function formatIssueLocation(issue: AuditIssue): string | undefined {
  if (issue.filePath === undefined) return undefined;
  return issue.line === undefined ? issue.filePath : `${issue.filePath}:${String(issue.line)}`;
}

export function printIssuePreview(issue: AuditIssue): void {
  const colorFunction = severityColor[issue.severity] ?? chalk.white;
  const location = formatIssueLocation(issue);

  console.log('');
  console.log(colorFunction(`● [${issue.severity.toUpperCase()}] ${issue.message}`));
  if (location !== undefined) {
    console.log(chalk.dim(`  ${location}`));
  }
  if (issue.details !== undefined) {
    console.log(chalk.white(`  ${issue.details}`));
  }
  if (issue.recommendation !== undefined) {
    console.log(chalk.cyan(`  → ${issue.recommendation}`));
  }
  if (issue.codeContext !== undefined && issue.codeContext.lines.length > 0) {
    console.log('');
    for (const contextLine of issue.codeContext.lines) {
      const linePrefix = `  ${String(contextLine.lineNumber).padStart(4)} │ `;
      if (contextLine.isIssueLine) {
        console.log(chalk.red(`${linePrefix}${contextLine.content}`));
      } else {
        console.log(chalk.dim(`${linePrefix}${contextLine.content}`));
      }
    }
  } else if (issue.snippet !== undefined) {
    console.log('');
    console.log(chalk.dim(`  ${String(issue.line ?? '').padStart(4)} │ `) + issue.snippet);
  }
  console.log('');
}

export function printDryRunPlan(plan: PostPlan): void {
  const placementLabel: Readonly<Record<CommentPlacement, string>> = {
    inline: 'inline comment on',
    file: 'file-level comment on',
    summary: 'summary comment:',
  };

  console.log(chalk.bold.cyan('\n── Dry run: no comments will be posted ──'));
  for (const comment of plan.comments) {
    console.log('');
    console.log(
      chalk.cyan(`── would post ${placementLabel[comment.placement]} ${comment.target} ──`),
    );
    console.log(comment.body);
  }
  if (plan.skippedAlreadyPosted > 0) {
    console.log('');
    console.log(
      chalk.dim(`⏭ Would skip ${String(plan.skippedAlreadyPosted)} already posted issue(s)`),
    );
  }
  if (plan.comments.length === 0) {
    console.log(chalk.dim('Nothing would be posted.'));
  }
  console.log('');
}

export function logBatchResult(batchResult: BatchPostResult): void {
  const parts: Array<string> = [];
  if (batchResult.postedInline > 0) {
    parts.push(`${String(batchResult.postedInline)} inline`);
  }
  if (batchResult.postedFileLevel > 0) {
    parts.push(`${String(batchResult.postedFileLevel)} file-level`);
  }
  if (batchResult.postedSummary > 0) {
    parts.push(`${String(batchResult.postedSummary)} in summary`);
  }
  if (parts.length > 0) {
    console.log(chalk.green(`✓ Posted ${parts.join(', ')} comment(s)`));
  }
  if (batchResult.hasPostedSkippedAspectsNotice === true) {
    console.log(chalk.green('✓ Posted a notice listing the skipped aspects'));
  }
  if (batchResult.skippedAlreadyPosted > 0) {
    console.log(
      chalk.dim(`⏭ Skipped ${String(batchResult.skippedAlreadyPosted)} already posted issue(s)`),
    );
  }
  if (
    parts.length === 0 &&
    batchResult.skippedAlreadyPosted === 0 &&
    batchResult.hasPostedSkippedAspectsNotice !== true
  ) {
    console.log(chalk.dim('Nothing to post.'));
  }
}

/**
 * Computes each issue's suppression fingerprint (see `computeIssueFingerprint`)
 * keyed by the issue object itself, so it can be threaded through the GitHub
 * posting pipeline the same way per-issue fix suggestions are — the aspect
 * association (`aspectId`) needed to compute it is only available here, at
 * `result.aspects`, and is otherwise lost once issues are flattened for
 * posting.
 */
export function computeFingerprintsByIssue(result: AuditResult): ReadonlyMap<AuditIssue, string> {
  const fingerprints = new Map<AuditIssue, string>();
  for (const aspect of result.aspects) {
    for (const issue of aspect.issues) {
      fingerprints.set(issue, computeIssueFingerprint(aspect.aspectId, issue));
    }
  }
  return fingerprints;
}

/**
 * Posts only the skipped-aspects notice (or prints it in a dry run) on the paths that end
 * without posting any issue, so a partial audit is still announced on the PR.
 */
export async function postSkippedAspectsNotice(
  poster: InlinePoster,
  result: AuditResult,
  isDryRun: boolean,
): Promise<void> {
  const skippedAspects = toUnrunAspects(result);
  if (skippedAspects.length === 0) return;
  if (isDryRun) {
    printDryRunPlan(poster.renderPlan([], undefined, undefined, skippedAspects));
    return;
  }
  logBatchResult(await poster.postBatch([], undefined, undefined, skippedAspects));
}
