import {
  type AspectId,
  type AspectResult,
  type AuditCategory,
  type ProductionReadiness,
} from '../types';

interface ReadinessLevel {
  readonly min: number;
  readonly max: number;
  readonly label: string;
}

const readinessLevels: ReadonlyArray<ReadinessLevel> = [
  { min: 0, max: 2, label: 'Not Production Ready' },
  { min: 3, max: 4, label: 'High Risk' },
  { min: 5, max: 6, label: 'Usable Prototype' },
  { min: 7, max: 8, label: 'Production Candidate' },
  { min: 9, max: 10, label: 'Enterprise Ready' },
];

function getLabelForLevel(level: number): string {
  for (const entry of readinessLevels) {
    if (level >= entry.min && level <= entry.max) {
      return entry.label;
    }
  }
  return 'Unknown';
}

function hasCriticalSecurityIssues(
  results: ReadonlyArray<AspectResult>,
  aspectCategories: ReadonlyMap<AspectId, AuditCategory>,
): boolean {
  return results.some((result) => {
    const category = aspectCategories.get(result.aspectId);
    if (category !== 'security') return false;
    return result.issues.some((issue) => issue.severity === 'critical');
  });
}

function hasCiPipeline(results: ReadonlyArray<AspectResult>): boolean {
  return results.some(
    (result) => result.aspectId === ('pipeline' as AspectId) && result.score > 30,
  );
}

function hasTests(results: ReadonlyArray<AspectResult>): boolean {
  return results.some(
    (result) => result.aspectId === ('test-coverage' as AspectId) && result.score > 20,
  );
}

function countIssuesBySeverity(
  results: ReadonlyArray<AspectResult>,
  severity: 'critical' | 'high',
): number {
  let count = 0;
  for (const result of results) {
    for (const issue of result.issues) {
      if (issue.severity === severity) {
        count++;
      }
    }
  }
  return count;
}

export function computeProductionReadiness(
  results: ReadonlyArray<AspectResult>,
  aspectCategories: ReadonlyMap<AspectId, AuditCategory>,
): ProductionReadiness {
  if (results.length === 0) {
    return {
      level: 0,
      label: 'Not Production Ready',
      mustFixCount: 0,
      shouldImproveCount: 0,
      blockers: [],
    };
  }

  const blockers: Array<string> = [];
  const averageScore = results.reduce((sum, result) => sum + result.score, 0) / results.length;

  // Base level from average score (0-100 mapped to 0-10, conservative rounding)
  let level = Math.floor(averageScore / 10);

  // Check for critical security issues — caps at 4
  const hasCriticalSecurity = hasCriticalSecurityIssues(results, aspectCategories);
  if (hasCriticalSecurity) {
    level = Math.min(level, 4);
    blockers.push('Critical security vulnerabilities must be resolved');
  }

  // Missing CI caps at 6
  const hasCi = hasCiPipeline(results);
  if (!hasCi) {
    level = Math.min(level, 6);
    blockers.push('No CI/CD pipeline detected');
  }

  // Missing tests caps at 5
  const hasTestCoverage = hasTests(results);
  if (!hasTestCoverage) {
    level = Math.min(level, 5);
    blockers.push('No test coverage detected');
  }

  // Count must-fix (critical + high) and should-improve (medium)
  const mustFixCount =
    countIssuesBySeverity(results, 'critical') + countIssuesBySeverity(results, 'high');
  let shouldImproveCount = 0;
  for (const result of results) {
    for (const issue of result.issues) {
      if (issue.severity === 'medium') {
        shouldImproveCount++;
      }
    }
  }

  level = Math.max(0, Math.min(10, level));
  const label = getLabelForLevel(level);

  return { level, label, mustFixCount, shouldImproveCount, blockers };
}
