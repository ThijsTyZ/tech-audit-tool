import { type AuditResult, type Severity, type AspectResult } from '../types';

export const allSeverityLevels: ReadonlyArray<Severity> = [
  'critical',
  'high',
  'medium',
  'low',
  'info',
];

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
    (aspect): AspectResult => {
      const filteredIssues = aspect.issues.filter((issue) => levelsSet.has(issue.severity));
      return {
        ...aspect,
        issues: filteredIssues,
        totalIssueCount: aspect.totalIssueCount ?? aspect.issues.length,
      };
    },
  );

  return {
    ...result,
    aspects: filteredAspects,
  };
}
