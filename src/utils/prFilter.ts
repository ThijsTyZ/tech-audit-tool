import path from 'node:path';

import { type AspectId, type AspectResult, type AuditContext, type AuditIssue } from '../types';

interface PrFilteredResult {
  readonly issues: ReadonlyArray<AuditIssue>;
  readonly errorCount: number;
  readonly warningCount: number;
}

/**
 * Filters issues to only those in files changed in the current PR.
 * Returns the filtered issues with recalculated error/warning counts.
 */
export function filterIssuesForPr(
  issues: ReadonlyArray<AuditIssue>,
  changedFiles: ReadonlyArray<string>,
  projectRoot: string,
): PrFilteredResult {
  const changedFilesSet: Set<string> = new Set(changedFiles);

  const filtered = issues.filter((issue) => {
    if (!issue.filePath) {
      return false;
    }

    const absolutePath = path.resolve(projectRoot, issue.filePath);
    return changedFilesSet.has(absolutePath);
  });

  return {
    issues: filtered,
    errorCount: filtered.filter((issue) => issue.severity !== 'low').length,
    warningCount: filtered.filter((issue) => issue.severity === 'low').length,
  };
}

/**
 * Creates an AspectResult indicating no issues were found in changed files.
 */
export function noPrIssuesResult(
  aspectId: AspectId,
  aspectName: string,
  label: string,
): AspectResult {
  return {
    aspectId,
    aspectName,
    score: 100,
    summary: `No ${label} issues in changed files.`,
    details: 'No issues found in files modified in this PR.',
    issues: [],
  };
}

/**
 * Applies PR-mode post-filtering to issues from a Docker-based aspect.
 * Returns a filtered result or an early-return AspectResult if no issues remain.
 */
export async function applyPrFilter(
  context: AuditContext,
  issues: ReadonlyArray<AuditIssue>,
  aspectId: AspectId,
  aspectName: string,
  label: string,
): Promise<PrFilteredResult | AspectResult> {
  const changedFiles = await context.getChangedFiles();
  const filtered = filterIssuesForPr(issues, changedFiles, context.projectRoot);

  if (filtered.issues.length === 0) {
    return noPrIssuesResult(aspectId, aspectName, label);
  }

  return filtered;
}

/**
 * Type guard: checks whether the result is a full AspectResult (early return)
 * or a PrFilteredResult (continue processing).
 */
export function isAspectResult(result: PrFilteredResult | AspectResult): result is AspectResult {
  return 'score' in result;
}
