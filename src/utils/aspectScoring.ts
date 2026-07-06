import { type AuditIssue } from '../types';

/**
 * Density-based scoring shared by pattern-scanning aspects: severity-weighted
 * deductions are normalized against the project size, so a single finding in a
 * large codebase barely moves the score while the same finding in a small
 * project weighs heavily.
 */
export function calculateDensityScore(
  issues: ReadonlyArray<AuditIssue>,
  fileCount: number,
): number {
  const normalizedFileCount = Math.max(1, fileCount);
  const rawDeduction = issues.reduce((sum, issue) => {
    if (issue.severity === 'medium') return sum + 5;
    return sum + 2;
  }, 0);
  const densityFactor = Math.min(rawDeduction, rawDeduction / (normalizedFileCount / 10));
  return Math.max(0, Math.round(100 - densityFactor));
}
