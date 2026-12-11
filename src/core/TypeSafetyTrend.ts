import { type AspectResult, type AuditResult, type TypeSafetyCounts } from '../types';

/** One type-safety count compared with the previous audit. */
export interface TypeSafetyDelta {
  readonly metric: keyof TypeSafetyCounts;
  readonly label: string;
  readonly current: number;
  readonly previous: number;
  /** Current minus previous; positive means less type-safe. */
  readonly delta: number;
}

export const typeSafetyLabels: Readonly<Record<keyof TypeSafetyCounts, string>> = {
  anyUsages: '`any` usages',
  typeAssertions: 'Type assertions',
  nonNullAssertions: 'Non-null assertions',
};

const typeSafetyMetrics: ReadonlyArray<keyof TypeSafetyCounts> = [
  'anyUsages',
  'typeAssertions',
  'nonNullAssertions',
];

/**
 * The full-project result of an aspect, or `undefined` when it did not run or only ran on a
 * sample of a large repository: a sample's counts are not comparable between audits.
 */
function fullResultOf(result: AuditResult, aspectId: string): AspectResult | undefined {
  const aspect = result.aspects.find((candidate) => candidate.aspectId === aspectId);
  return aspect === undefined || aspect.sampling !== undefined ? undefined : aspect;
}

function metricOf(aspect: AspectResult, name: string): number {
  return aspect.metrics?.[name] ?? 0;
}

/**
 * The project's type-safety counts, from the `typescript-types` and `typescript-casting`
 * metrics. `undefined` unless both aspects ran on every file, so a trend never compares a
 * partial count with a full one.
 */
export function collectTypeSafetyCounts(result: AuditResult): TypeSafetyCounts | undefined {
  const types = fullResultOf(result, 'typescript-types');
  const casting = fullResultOf(result, 'typescript-casting');
  if (types?.metrics === undefined || casting?.metrics === undefined) return undefined;
  return {
    anyUsages: metricOf(types, 'anyTypes') + metricOf(casting, 'anyCasts'),
    typeAssertions: metricOf(casting, 'forceCasts') + metricOf(casting, 'regularCasts'),
    nonNullAssertions: metricOf(casting, 'nonNullAssertions'),
  };
}

export function compareTypeSafety(
  current: TypeSafetyCounts,
  previous: TypeSafetyCounts,
): ReadonlyArray<TypeSafetyDelta> {
  return typeSafetyMetrics.map((metric) => ({
    metric,
    label: typeSafetyLabels[metric],
    current: current[metric],
    previous: previous[metric],
    delta: current[metric] - previous[metric],
  }));
}

/** Whether any count went up: the code became less type-safe. */
export function isTypeSafetyRegression(counts: TypeSafetyCounts): boolean {
  return typeSafetyMetrics.some((metric) => counts[metric] > 0);
}

/** `+3`, `-2` or `0`. */
export function formatSignedCount(value: number): string {
  return value > 0 ? `+${value.toString()}` : value.toString();
}

/** One-line summary such as "`any` usages +2, Type assertions -1, Non-null assertions 0". */
export function describeTypeSafetyCounts(counts: TypeSafetyCounts): string {
  return typeSafetyMetrics
    .map((metric) => `${typeSafetyLabels[metric]} ${formatSignedCount(counts[metric])}`)
    .join(', ');
}

/** Converts deltas back to counts, for the regression check and the one-line summary. */
export function deltasToCounts(deltas: ReadonlyArray<TypeSafetyDelta>): TypeSafetyCounts {
  const counts: Record<keyof TypeSafetyCounts, number> = {
    anyUsages: 0,
    typeAssertions: 0,
    nonNullAssertions: 0,
  };
  for (const delta of deltas) counts[delta.metric] = delta.delta;
  return counts;
}

/** Validates a stored type-safety record from a history file. */
export function isTypeSafetyCounts(value: unknown): value is TypeSafetyCounts {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Readonly<Record<string, unknown>>;
  return typeSafetyMetrics.every((metric) => typeof record[metric] === 'number');
}
