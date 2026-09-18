import { type AuditResult, type Severity, type AspectResult } from '../types';

export const allSeverityLevels: ReadonlyArray<Severity> = [
  'critical',
  'high',
  'medium',
  'low',
  'info',
];

/**
 * Whether `severity` is at least as severe as `threshold`. `allSeverityLevels`
 * runs most severe first, so a lower index means a more severe level.
 */
export function isSeverityAtLeast(severity: Severity, threshold: Severity): boolean {
  return allSeverityLevels.indexOf(severity) <= allSeverityLevels.indexOf(threshold);
}

/**
 * Filters an AuditResult to only include issues whose severity matches the provided levels.
 * If the levels array is empty or contains all severity levels, the original result is returned unchanged.
 * Scores are not recalculated — they reflect overall code quality, not the visible issue count.
 */
export function filterResultsByLevel(
  result: AuditResult,
  levels: ReadonlyArray<Severity>,
): AuditResult {
  if (levels.length === 0) {
    return result;
  }

  const levelsSet = new Set<Severity>(levels);

  if (allSeverityLevels.every((level) => levelsSet.has(level))) {
    return result;
  }

  const filteredAspects: ReadonlyArray<AspectResult> = result.aspects.map(
    (aspect): AspectResult => ({
      ...aspect,
      issues: aspect.issues.filter((issue) => levelsSet.has(issue.severity)),
    }),
  );

  return {
    ...result,
    aspects: filteredAspects,
  };
}
