import {
  type AspectId,
  type AspectResult,
  type AuditCategory,
  type Confidence,
  type QualityDebt,
  type Severity,
} from '../types';
import { isDisputedByConsensus } from './AiConsensus';
import { resolveConfidence } from '../utils/confidenceFilter';

/**
 * Base debt weight per severity. Chosen so that a single critical issue
 * outweighs several lower-severity ones, matching how the gatekeeper already
 * treats severity elsewhere (e.g. the security score cap).
 */
const severityWeights: Readonly<Record<Severity, number>> = {
  critical: 8,
  high: 4,
  medium: 2,
  low: 1,
  info: 0,
};

/**
 * Confidence multiplier: shaky findings still count toward the budget (so
 * aspects that under-report confidence don't get a free pass) but weigh less
 * than a high-confidence finding of the same severity.
 */
const confidenceMultipliers: Readonly<Record<Confidence, number>> = {
  high: 1,
  medium: 0.7,
  low: 0.4,
};

function issueDebt(severity: Severity, confidence: Confidence | undefined): number {
  return severityWeights[severity] * confidenceMultipliers[resolveConfidence(confidence)];
}

/**
 * Computes the weighted "quality debt" a PR has accumulated, as an alternative
 * to a binary pass/fail gate: instead of failing outright below a score
 * threshold, a PR may add up to a configured budget of debt before the gate
 * blocks it.
 *
 * Debt is a severity x confidence weighted sum over `results.issues`. In PR
 * mode, `results` is expected to already be diff-aware (see
 * `applyDiffAwareness`), so pre-existing issues outside the diff have been
 * demoted or suppressed and contribute little or no debt — the budget tracks
 * what the PR itself introduces, not the whole codebase's backlog.
 */
export function computeQualityDebt(
  results: ReadonlyArray<AspectResult>,
  aspectCategories: ReadonlyMap<AspectId, AuditCategory>,
): QualityDebt {
  let overall = 0;
  const byCategory: Partial<Record<AuditCategory, number>> = {};

  for (const result of results) {
    const category = aspectCategories.get(result.aspectId);
    for (const issue of result.issues) {
      // A finding a second model disputed (`ai.consensus`) is reported but adds no debt.
      if (isDisputedByConsensus(issue)) continue;
      const debt = issueDebt(issue.severity, issue.confidence);
      if (debt === 0) continue;

      overall += debt;
      if (category !== undefined) {
        byCategory[category] = (byCategory[category] ?? 0) + debt;
      }
    }
  }

  const roundedByCategory: Partial<Record<AuditCategory, number>> = {};
  for (const [category, debt] of Object.entries(byCategory)) {
    roundedByCategory[category as AuditCategory] = Math.round(debt * 10) / 10;
  }

  return {
    overall: Math.round(overall * 10) / 10,
    byCategory: roundedByCategory,
  };
}
