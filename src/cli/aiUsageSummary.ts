import chalk from 'chalk';

import { describeCacheReuse, formatCount, formatUsd } from '../core/AiUsageTracker';
import { type AiConsensusSummary, type AiUsageReport } from '../types';

/** One-line summary of the run's AI usage, plus a warning when the AI budget ran out. */
export function printAiUsageSummary(aiUsage: AiUsageReport): void {
  const { total, budget } = aiUsage;
  const unpricedNote =
    total.unpricedCallCount > 0
      ? ` (${formatCount(total.unpricedCallCount)} without a known price)`
      : '';
  const cacheReuse = describeCacheReuse(total);
  const cacheNote = cacheReuse === undefined ? '' : `; ${cacheReuse}`;
  console.log(
    `AI usage: ${formatCount(total.callCount)} call${total.callCount === 1 ? '' : 's'}, ` +
      `${formatCount(total.inputTokens + total.cacheReadInputTokens + total.cacheWriteInputTokens)} input and ` +
      `${formatCount(total.outputTokens)} output tokens, estimated ${formatUsd(total.estimatedCostUsd)}${unpricedNote}${cacheNote}`,
  );
  const models = [...new Set(aiUsage.aspects.flatMap((aspect) => aspect.models))].toSorted(
    (first, second) => first.localeCompare(second, 'en'),
  );
  if (models.length > 0) {
    console.log(`AI model${models.length === 1 ? '' : 's'} used: ${models.join(', ')}`);
  }
  const pending = aiUsage.pendingCallCount ?? 0;
  if (pending > 0) {
    console.warn(
      chalk.yellow(
        `AI usage is incomplete: ${formatCount(pending)} AI call(s) of timed-out aspects had not ` +
          'answered yet, so their tokens and cost are not counted.',
      ),
    );
  }
  if (budget === undefined) return;

  const spent = `${formatUsd(budget.spentUsd)} of ${formatUsd(budget.limitUsd)}`;
  if (budget.isExhausted) {
    const limited = aiUsage.aspects.filter((aspect) => aspect.isLimitedByBudget);
    console.warn(
      chalk.yellow(
        `AI budget used up (${spent}): ${formatCount(limited.length)} aspect(s) ran without AI ` +
          `or were skipped, ${formatCount(budget.blockedCallCount)} AI call(s) refused.`,
      ),
    );
  } else {
    console.log(`AI budget: ${spent} used.`);
  }
}

/**
 * Warns about the `ai.consensus` outcomes that change the gate: findings the second model
 * disputed (reported, but not failing the gate) and findings it could not verify.
 */
export function printAiConsensusSummary(summary: AiConsensusSummary): void {
  if (summary.disputed > 0) {
    console.warn(
      chalk.yellow(
        `AI consensus: a second model disputed ${formatCount(summary.disputed)} finding(s) ` +
          `(confirmed ${formatCount(summary.confirmed)}); disputed findings are reported but do not fail the gate.`,
      ),
    );
  }
  if (summary.unverified > 0) {
    console.warn(
      chalk.yellow(
        `AI consensus: ${formatCount(summary.unverified)} finding(s) could not be verified by the ` +
          'second model and count toward the gate as usual.',
      ),
    );
  }
}
