import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { isDependencyFilePath } from '../../utils/lockfiles';
import { parseDiffFileChanges, type DiffFileChange } from '../../utils/unifiedDiff';

/** Domains holding less than this share of the changed lines are incidental, not a real second concern. */
const minimumDomainShare = 0.1;
const minimumDomainLines = 5;
/** Up to this many substantial domains a PR still reads as focused. */
const focusedDomainCount = 3;
const highSpreadDomainCount = 6;

/** A refactor/feature mix only matters once both sides are more than a stray line. */
const minimumMixedLines = 30;
const minimumRestructuredFiles = 2;

const sourceExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const workspaceDirectoryNames = new Set(['packages', 'apps', 'libs', 'services']);
const rootDomainLabel = '(project root)';

/**
 * References that tie a PR back to tracked work: GitHub issues (`#123`, `GH-123`,
 * an issue URL) and Jira-style keys (`ABC-123`).
 */
const issueReferencePatterns: ReadonlyArray<RegExp> = [
  /#\d+/,
  /\bGH-\d+\b/i,
  /\b[A-Z][A-Z\d]+-\d+\b/,
  /github\.com\/[^\s/]+\/[^\s/]+\/issues\/\d+/i,
];

const featureCommitPattern = /^(?:feat|feature)(?:\([^)]*\))?!?:/i;
const restructureCommitPattern = /^(?:refactor|chore|style)(?:\([^)]*\))?!?:/i;

interface DomainStats {
  readonly domain: string;
  readonly fileCount: number;
  readonly changedLines: number;
}

interface MixedChangeStats {
  readonly addedSourceFiles: ReadonlyArray<string>;
  readonly restructuredFiles: ReadonlyArray<string>;
  readonly addedLines: number;
  readonly restructuredLines: number;
}

function isSourceFile(filePath: string): boolean {
  const normalized = filePath.replaceAll('\\', '/').toLowerCase();
  const fileName = path.posix.basename(normalized);
  if (fileName.endsWith('.d.ts') || fileName.includes('.min.') || fileName.includes('.bundle.')) {
    return false;
  }
  return sourceExtensions.some((extension) => fileName.endsWith(extension));
}

function isTestFile(filePath: string): boolean {
  const normalized = filePath.replaceAll('\\', '/').toLowerCase();
  return (
    normalized.includes('.test.') ||
    normalized.includes('.spec.') ||
    normalized.includes('/__tests__/')
  );
}

/**
 * Maps a changed file to the domain it belongs to: the workspace package in a
 * monorepo, otherwise the first directory below `src/`. Tests live in the domain
 * of the code they cover, so a feature plus its test counts as one domain.
 */
function resolveDomain(filePath: string): string {
  const normalized = filePath.replaceAll('\\', '/');
  const segments = normalized.split('/').filter((segment) => segment.length > 0);

  const workspaceIndex = segments.findIndex((segment) =>
    workspaceDirectoryNames.has(segment.toLowerCase()),
  );
  const workspaceName = workspaceIndex === -1 ? undefined : segments[workspaceIndex + 1];
  if (workspaceName !== undefined) {
    return `${segments[workspaceIndex] ?? ''}/${workspaceName}`;
  }

  const sourceIndex = segments.indexOf('src');
  const domainSegments = sourceIndex === -1 ? segments : segments.slice(sourceIndex + 1);

  // The last segment is the file itself; a file directly in the domain root has
  // no directory of its own.
  const firstDirectory = domainSegments.length > 1 ? domainSegments[0] : undefined;
  return firstDirectory ?? rootDomainLabel;
}

function collectDomainStats(changes: ReadonlyArray<DiffFileChange>): ReadonlyArray<DomainStats> {
  const fileCountByDomain = new Map<string, number>();
  const linesByDomain = new Map<string, number>();

  for (const change of changes) {
    if (!isSourceFile(change.filePath)) continue;

    const domain = resolveDomain(change.filePath);
    fileCountByDomain.set(domain, (fileCountByDomain.get(domain) ?? 0) + 1);
    linesByDomain.set(domain, (linesByDomain.get(domain) ?? 0) + change.added + change.deleted);
  }

  return [...fileCountByDomain.entries()]
    .map(([domain, fileCount]) => ({
      domain,
      fileCount,
      changedLines: linesByDomain.get(domain) ?? 0,
    }))
    .toSorted((first, second) => second.changedLines - first.changedLines);
}

function selectSubstantialDomains(domains: ReadonlyArray<DomainStats>): ReadonlyArray<DomainStats> {
  const totalLines = domains.reduce((sum, domain) => sum + domain.changedLines, 0);
  if (totalLines === 0) return [];

  return domains.filter(
    (domain) =>
      domain.changedLines >= minimumDomainLines &&
      domain.changedLines / totalLines >= minimumDomainShare,
  );
}

/**
 * Splits the change into "new behaviour" (added source files) and "moved or
 * rewritten code" (renamed/deleted files, and edits that replace roughly as much
 * as they add). A PR doing both at once is hard to review: the reviewer cannot
 * tell which diff lines are the feature and which are the move.
 */
function collectMixedChangeStats(changes: ReadonlyArray<DiffFileChange>): MixedChangeStats {
  const addedSourceFiles: Array<string> = [];
  const restructuredFiles: Array<string> = [];
  let addedLines = 0;
  let restructuredLines = 0;

  for (const change of changes) {
    if (!isSourceFile(change.filePath) || isTestFile(change.filePath)) continue;

    if (change.status === 'added') {
      addedSourceFiles.push(change.filePath);
      addedLines += change.added;
      continue;
    }

    if (change.status === 'renamed' || change.status === 'deleted') {
      restructuredFiles.push(change.filePath);
      restructuredLines += change.added + change.deleted;
      continue;
    }

    // A rewrite in place: about as many lines removed as added.
    const isRewrite =
      change.deleted >= minimumMixedLines &&
      change.added >= change.deleted * 0.7 &&
      change.added <= change.deleted * 1.4;
    if (isRewrite) {
      restructuredFiles.push(change.filePath);
      restructuredLines += change.deleted;
    }
  }

  return { addedSourceFiles, restructuredFiles, addedLines, restructuredLines };
}

function hasIssueReference(text: string): boolean {
  return issueReferencePatterns.some((pattern) => pattern.test(text));
}

function severityForDomainCount(domainCount: number): Severity {
  if (domainCount >= highSpreadDomainCount) return 'high';
  if (domainCount > focusedDomainCount + 1) return 'medium';
  return 'low';
}

function deductionForSeverity(severity: Severity): number {
  if (severity === 'high') return 30;
  if (severity === 'medium') return 18;
  return 8;
}

function formatDomainList(domains: ReadonlyArray<DomainStats>): string {
  return domains
    .map(
      (domain) =>
        `${domain.domain} (${domain.fileCount.toString()} file(s), ${domain.changedLines.toString()} line(s))`,
    )
    .join(', ');
}

function formatFileList(files: ReadonlyArray<string>): string {
  const shown = files.slice(0, 3).map((file) => path.posix.basename(file.replaceAll('\\', '/')));
  const remaining = files.length - shown.length;
  return remaining > 0 ? `${shown.join(', ')} and ${remaining.toString()} more` : shown.join(', ');
}

export class BranchHygieneAspect implements AuditAspect {
  public readonly id = 'branch-hygiene' as AspectId;
  public readonly name = 'PR & Branch Hygiene (PR)';

  public async run(context: AuditContext): Promise<AspectResult> {
    if (!context.isPullRequestMode) {
      return this.skipped('PR hygiene checks only apply in PR mode.', 'Skipped — not in PR mode.');
    }

    const diff = await context.getDiff();
    const changes = parseDiffFileChanges(diff);

    if (changes.length === 0) {
      return this.skipped(
        'No changed files detected in this PR.',
        'No diff was found between the base and head refs.',
      );
    }

    // A lockfile/manifest bump touches unrelated trees by nature; judging its
    // domain spread or intent would flag every dependency update.
    const nonDependencyChanges = changes.filter((change) => !isDependencyFilePath(change.filePath));
    if (nonDependencyChanges.length === 0) {
      return this.skipped(
        'Dependency-only PR — hygiene checks skipped.',
        'Only lockfile/manifest changes were found, so domain spread and refactor/feature mixing are not meaningful.',
      );
    }

    const commits = await context.getPullRequestCommits();
    const issues: Array<AuditIssue> = [];

    const domains = collectDomainStats(nonDependencyChanges);
    const substantialDomains = selectSubstantialDomains(domains);
    const spreadIssue = this.buildSpreadIssue(substantialDomains);
    if (spreadIssue !== undefined) issues.push(spreadIssue);

    const mixedStats = collectMixedChangeStats(nonDependencyChanges);
    const mixedIssue = this.buildMixedIssue(mixedStats, commits);
    if (mixedIssue !== undefined) issues.push(mixedIssue);

    const linkIssue = this.buildMissingLinkIssue(context, commits);
    if (linkIssue !== undefined) issues.push(linkIssue);

    const totalDeduction = issues.reduce(
      (sum, issue) => sum + deductionForSeverity(issue.severity),
      0,
    );
    const score = Math.max(0, 100 - totalDeduction);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length === 0
          ? `Focused PR: ${substantialDomains.length.toString()} domain(s) touched, with a clear intent.`
          : `${issues.length.toString()} PR hygiene issue(s): ${issues.map((issue) => issue.message.split(':', 1)[0] ?? '').join('; ')}.`,
      details: `Changed ${changes.length.toString()} file(s) across ${domains.length.toString()} domain(s), of which ${substantialDomains.length.toString()} are substantial: ${formatDomainList(substantialDomains) || 'none'}. Added ${mixedStats.addedSourceFiles.length.toString()} new source file(s) (${mixedStats.addedLines.toString()} line(s)) and restructured ${mixedStats.restructuredFiles.length.toString()} file(s) (${mixedStats.restructuredLines.toString()} line(s)). ${commits.length.toString()} commit(s) in range.`,
      issues,
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private skipped(summary: string, details: string): AspectResult {
    return {
      aspectId: 'branch-hygiene' as AspectId,
      aspectName: 'PR & Branch Hygiene (PR)',
      score: 100,
      summary,
      details,
      issues: [],
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private buildSpreadIssue(substantialDomains: ReadonlyArray<DomainStats>): AuditIssue | undefined {
    if (substantialDomains.length <= focusedDomainCount) return undefined;

    return {
      severity: severityForDomainCount(substantialDomains.length),
      message: `PR spans ${substantialDomains.length.toString()} unrelated domains: ${formatDomainList(substantialDomains)}`,
      recommendation:
        'Split the change so each PR covers one domain; a reviewer can then judge it against a single set of concerns.',
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private buildMixedIssue(
    stats: MixedChangeStats,
    commits: ReadonlyArray<string>,
  ): AuditIssue | undefined {
    const hasFeatureCommit = commits.some((commit) => featureCommitPattern.test(commit));
    const hasRestructureCommit = commits.some((commit) => restructureCommitPattern.test(commit));
    const isMixedByCommits = hasFeatureCommit && hasRestructureCommit;

    const isMixedByFiles =
      stats.addedSourceFiles.length > 0 &&
      stats.restructuredFiles.length >= minimumRestructuredFiles &&
      stats.addedLines >= minimumMixedLines &&
      stats.restructuredLines >= minimumMixedLines;

    if (!isMixedByCommits && !isMixedByFiles) return undefined;

    const evidence = isMixedByFiles
      ? `adds ${stats.addedSourceFiles.length.toString()} new source file(s) (${formatFileList(stats.addedSourceFiles)}) while restructuring ${stats.restructuredFiles.length.toString()} existing file(s) (${formatFileList(stats.restructuredFiles)})`
      : 'contains both feature and refactor/chore commits';

    return {
      severity: 'medium',
      message: `PR mixes new functionality with refactoring: it ${evidence}`,
      recommendation:
        'Land the refactor first as its own PR, then the feature on top — mixed diffs hide behaviour changes among moved code.',
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private buildMissingLinkIssue(
    context: AuditContext,
    commits: ReadonlyArray<string>,
  ): AuditIssue | undefined {
    const title = context.pullRequestTitle ?? '';
    const description = context.pullRequestDescription ?? '';

    // Without PR metadata (e.g. a local base..head review) the commit subjects
    // are the only evidence available; don't demand a link that has nowhere to live.
    if (title === '' && description === '' && commits.length === 0) return undefined;

    const searchText = [title, description, ...commits].join('\n');
    if (hasIssueReference(searchText)) return undefined;

    return {
      severity: 'low',
      message: 'PR has no linked issue or tracking reference',
      recommendation:
        'Reference the issue this PR resolves (e.g. "Closes #123") in the title, description, or a commit message, so the change can be traced back to the work it belongs to.',
    };
  }
}
