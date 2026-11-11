import chalk from 'chalk';

import { formatCount, formatUsd } from '../core/AiUsageTracker';
import { type AiUsageReport } from '../types';

/** One-line summary of the run's AI usage, plus a warning when the AI budget ran out. */
export function printAiUsageSummary(aiUsage: AiUsageReport): void {
  const { total, budget } = aiUsage;
  const unpricedNote =
    total.unpricedCallCount > 0
      ? ` (${formatCount(total.unpricedCallCount)} without a known price)`
      : '';
  console.log(
    `AI usage: ${formatCount(total.callCount)} call${total.callCount === 1 ? '' : 's'}, ` +
      `${formatCount(total.inputTokens + total.cacheReadInputTokens + total.cacheWriteInputTokens)} input and ` +
      `${formatCount(total.outputTokens)} output tokens, estimated ${formatUsd(total.estimatedCostUsd)}${unpricedNote}`,
  );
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
