import {
  type AspectId,
  type AspectResult,
  type AuditCategory,
  type Severity,
  type TechDebtEstimate,
} from '../types';

/**
 * Default remediation effort per issue, in hours, keyed by severity. Deliberately
 * coarse: the point is a defensible order-of-magnitude figure for a management
 * conversation, not a precise per-issue estimate. Tunable via
 * `techDebt.hoursBySeverity` in `.techauditrc.json`.
 */
export const defaultHoursBySeverity: Readonly<Record<Severity, number>> = {
  critical: 8,
  high: 4,
  medium: 2,
  low: 0.5,
  info: 0,
};

export const defaultHourlyRate = 85;
export const defaultCurrency = 'EUR';

export interface TechDebtOptions {
  readonly hoursBySeverity?: Partial<Readonly<Record<Severity, number>>>;
  readonly hourlyRate?: number;
  readonly currency?: string;
}

function roundHours(value: number): number {
  return Math.round(value * 100) / 100;
}

function resolveHoursBySeverity(
  overrides: Partial<Readonly<Record<Severity, number>>> | undefined,
): Readonly<Record<Severity, number>> {
  if (overrides === undefined) {
    return defaultHoursBySeverity;
  }

  return {
    critical: overrides.critical ?? defaultHoursBySeverity.critical,
    high: overrides.high ?? defaultHoursBySeverity.high,
    medium: overrides.medium ?? defaultHoursBySeverity.medium,
    low: overrides.low ?? defaultHoursBySeverity.low,
    info: overrides.info ?? defaultHoursBySeverity.info,
  };
}

/**
 * Translates the open issues across all aspects into an estimated remediation
 * cost, expressed in both hours and money. Issues that merely report an aspect's
 * own execution failure (`isExecutionFailure`) are ignored — they are noise, not
 * debt in the codebase.
 *
 * Trending is handled separately: the total is recorded on each score-history
 * entry, and `ScoreComparison` exposes the delta versus the previous audit.
 */
export function estimateTechDebt(
  aspects: ReadonlyArray<AspectResult>,
  aspectCategories: ReadonlyMap<AspectId, AuditCategory>,
  options: TechDebtOptions = {},
): TechDebtEstimate {
  const hoursBySeverityWeights = resolveHoursBySeverity(options.hoursBySeverity);
  const hourlyRate = options.hourlyRate ?? defaultHourlyRate;
  const currency = options.currency ?? defaultCurrency;

  const hoursBySeverity: Partial<Record<Severity, number>> = {};
  const hoursByCategory: Partial<Record<AuditCategory, number>> = {};
  let totalHours = 0;
  let issueCount = 0;

  for (const aspect of aspects) {
    const category = aspectCategories.get(aspect.aspectId);
    for (const issue of aspect.issues) {
      if (issue.isExecutionFailure === true) {
        continue;
      }

      const issueHours = hoursBySeverityWeights[issue.severity];
      if (issueHours <= 0) {
        continue;
      }

      totalHours += issueHours;
      issueCount += 1;
      hoursBySeverity[issue.severity] = (hoursBySeverity[issue.severity] ?? 0) + issueHours;
      if (category !== undefined) {
        hoursByCategory[category] = (hoursByCategory[category] ?? 0) + issueHours;
      }
    }
  }

  const roundedBySeverity: Partial<Record<Severity, number>> = {};
  for (const [severity, hours] of Object.entries(hoursBySeverity)) {
    roundedBySeverity[severity as Severity] = roundHours(hours);
  }

  const roundedByCategory: Partial<Record<AuditCategory, number>> = {};
  for (const [category, hours] of Object.entries(hoursByCategory)) {
    roundedByCategory[category as AuditCategory] = roundHours(hours);
  }

  return {
    totalHours: roundHours(totalHours),
    // Cost is derived from the unrounded sum so fractional per-severity weights
    // (e.g. `low: 0.25`) aren't distorted by the display rounding of totalHours.
    totalCost: Math.round(totalHours * hourlyRate),
    currency,
    hourlyRate,
    issueCount,
    hoursBySeverity: roundedBySeverity,
    hoursByCategory: roundedByCategory,
  };
}

/**
 * Formats a money figure with thousands separators and no decimals, e.g.
 * `formatCost(2083, 'EUR')` -> `"EUR 2,083"`. Kept dependency-free (no `Intl`
 * locale assumptions) so report output is stable across environments.
 */
export function formatCost(amount: number, currency: string): string {
  const rounded = Math.round(Math.abs(amount));
  const digits = rounded.toString();
  const groups: Array<string> = [];

  for (let end = digits.length; end > 0; end -= 3) {
    groups.unshift(digits.slice(Math.max(0, end - 3), end));
  }

  const sign = amount < 0 ? '-' : '';
  return `${sign}${currency} ${groups.join(',')}`;
}
