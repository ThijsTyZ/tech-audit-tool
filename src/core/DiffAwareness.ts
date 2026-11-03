import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditContext,
  type AuditIssue,
  type DiffAwareMode,
  type Severity,
} from '../types';
import { extractChangedLineRangesByFile, type LineRange } from '../utils/unifiedDiff';

type IssueClassification = 'in-diff' | 'pre-existing';

const demotedSeverities: Readonly<Record<Severity, Severity>> = {
  critical: 'high',
  high: 'medium',
  medium: 'low',
  low: 'info',
  info: 'info',
};

const prProcessAspectIds = new Set<string>([
  'pr-size',
  'pr-description',
  'branch-hygiene',
  'commit-message-quality',
  'generated-file-edits',
]);

function classifyIssue(
  issue: AuditIssue,
  rangesByAbsolutePath: ReadonlyMap<string, ReadonlyArray<LineRange>>,
  projectRoot: string,
  aspectId?: AspectId,
): IssueClassification {
  if (issue.isExecutionFailure === true) {
    // Aspect timeouts/errors report tooling failure, not a finding about the
    // audited code; never suppress or demote them.
    return 'in-diff';
  }

  if (issue.isIntroducedByChange === true) {
    // The aspect traced the finding to the change itself (e.g. a deleted file).
    return 'in-diff';
  }

  if (issue.filePath === undefined) {
    if (aspectId !== undefined && prProcessAspectIds.has(aspectId)) {
      return 'in-diff';
    }
    // General project-level findings without a file path are outside the PR diff.
    return 'pre-existing';
  }

  const absolutePath = path.resolve(projectRoot, issue.filePath);
  const ranges = rangesByAbsolutePath.get(absolutePath);
  if (ranges === undefined) {
    // The file was not touched by this PR at all.
    return 'pre-existing';
  }

  if (issue.line === undefined) {
    // File-level finding on a file the PR did change; give it the benefit of
    // the doubt and keep full severity.
    return 'in-diff';
  }

  const { line } = issue;
  const isOnChangedLine = ranges.some((range) => line >= range.start && line <= range.end);
  return isOnChangedLine ? 'in-diff' : 'pre-existing';
}

function demoteIssue(issue: AuditIssue): AuditIssue {
  const demotedSeverity = demotedSeverities[issue.severity];
  const note = `Pre-existing: this code is outside the PR diff (severity demoted from ${issue.severity}).`;
  return {
    ...issue,
    severity: demotedSeverity,
    details: issue.details === undefined ? note : `${issue.details}\n\n${note}`,
  };
}

function processAspectResult(
  result: AspectResult,
  mode: DiffAwareMode,
  rangesByAbsolutePath: ReadonlyMap<string, ReadonlyArray<LineRange>>,
  projectRoot: string,
): AspectResult {
  let preExistingCount = 0;
  const processedIssues: Array<AuditIssue> = [];

  for (const issue of result.issues) {
    if (classifyIssue(issue, rangesByAbsolutePath, projectRoot, result.aspectId) === 'in-diff') {
      processedIssues.push(issue);
      continue;
    }
    preExistingCount++;
    if (mode === 'demote') {
      processedIssues.push(demoteIssue(issue));
    }
    // In suppress mode the pre-existing issue is dropped entirely.
  }

  if (preExistingCount === 0) {
    return result;
  }

  const issueCountSuffix = preExistingCount === 1 ? '' : 's';
  const action = mode === 'demote' ? 'demoted' : 'suppressed';
  const note = `_Diff-aware PR mode: ${action} ${preExistingCount.toString()} pre-existing issue${issueCountSuffix} outside the PR diff._`;

  let updatedSummary = result.summary;
  if (mode === 'suppress' && processedIssues.length === 0 && result.issues.length > 0) {
    updatedSummary = `No issues in PR diff (${preExistingCount.toString()} pre-existing issue${issueCountSuffix} suppressed).`;
  }

  return {
    ...result,
    summary: updatedSummary,
    details: result.details === '' ? note : `${result.details}\n\n${note}`,
    issues: processedIssues,
  };
}

/**
 * Applies diff-aware severity weighting to PR-mode results: issues on lines the
 * PR actually changed keep their full severity, while issues on untouched code
 * are demoted one severity step (default) or suppressed, per
 * `config.diffAware.mode`. Keeps the gatekeeper focused on what the PR
 * introduces ("you did not break this").
 *
 * Issue `message`/`snippet`/`filePath` are never modified, so baseline
 * fingerprints (see `computeIssueFingerprint`) keep matching across runs.
 */
export async function applyDiffAwareness(
  results: ReadonlyArray<AspectResult>,
  context: AuditContext,
): Promise<ReadonlyArray<AspectResult>> {
  const mode = context.config.diffAware?.mode ?? 'demote';
  if (mode === 'off') {
    return results;
  }

  let diffText: string;
  try {
    diffText = await context.getDiff();
  } catch {
    // Without a diff nothing can be classified; leave results untouched.
    return results;
  }
  if (diffText.trim() === '') {
    return results;
  }

  // Diff paths are relative to the git root (the monorepo root when auditing a
  // workspace); issue paths are relative to the project root. Normalize both to
  // absolute paths so they can be compared.
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const rangesByAbsolutePath = new Map<string, ReadonlyArray<LineRange>>();
  for (const [filePath, ranges] of extractChangedLineRangesByFile(diffText)) {
    rangesByAbsolutePath.set(path.resolve(gitRoot, filePath), ranges);
  }

  return results.map((result) =>
    processAspectResult(result, mode, rangesByAbsolutePath, context.projectRoot),
  );
}
