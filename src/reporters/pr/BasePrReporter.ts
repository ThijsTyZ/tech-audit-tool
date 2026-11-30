import { createHash } from 'node:crypto';

import { formatConsensusNote } from '../../core/AiConsensus';
import { reportGenerator } from '../../core/ReportGenerator';
import {
  type AuditConfig,
  type AuditIssue,
  type AuditResult,
  type Confidence,
  type FixSuggestion,
  type IssueConsensus,
  type Severity,
  type SkippedAspect,
} from '../../types';
import { describeCoverageGaps, isCoverageIncomplete } from '../../utils/aiStructuredResponse';
import { sanitizeCommentText } from '../../utils/commentSanitizer';
import { getLanguageFromFilePath } from '../../utils/languageDetection';
import { formatCodeFence, formatInlineCode } from '../../utils/markdownCode';

/**
 * Platform-independent core shared by the GitHub, GitLab, Bitbucket and Azure DevOps
 * PR reporters: comment rendering, dedupe/false-positive markers, diff-based placement
 * and the inline poster. Each platform only supplies a `PrPlatformAdapter` (diff lines,
 * existing markers, permalinks, and how rendered comments are published) plus a
 * `PrPlatform` (PR URL and full-report posting).
 */

export interface InlineableIssue extends AuditIssue {
  readonly filePath: string;
  readonly line: number;
}

export interface FileLevelIssue extends AuditIssue {
  readonly filePath: string;
}

/**
 * Where a comment for an issue can land on the PR:
 * - 'inline': the exact line is part of the diff
 * - 'file': the file is changed in the PR but the line is outside the diff
 * - 'summary': the issue has no file, or the file is not part of the PR
 */
export type CommentPlacement = 'inline' | 'file' | 'summary';

export interface BatchPostResult {
  readonly postedInline: number;
  readonly postedFileLevel: number;
  readonly postedSummary: number;
  readonly skippedAlreadyPosted: number;
  /** Whether a notice listing the aspects that did not run (e.g. no Docker) was posted. */
  readonly hasPostedSkippedAspectsNotice?: boolean;
}

export interface PlannedComment {
  readonly placement: CommentPlacement;
  readonly target: string;
  readonly body: string;
}

export interface PostPlan {
  readonly comments: ReadonlyArray<PlannedComment>;
  readonly skippedAlreadyPosted: number;
}

export interface FalsePositiveMark {
  readonly fingerprint: string;
  readonly reason: string;
  readonly markedBy: string;
}

export interface InlinePoster {
  readonly getPlacement: (issue: AuditIssue) => CommentPlacement;
  readonly isAlreadyPosted: (issue: AuditIssue) => boolean;
  /**
   * `skippedAspects` (e.g. Docker-based aspects without Docker) are announced in one summary
   * comment alongside the issues, once per distinct set: a rerun with the same set skips it.
   */
  readonly renderPlan: (
    issues: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
    fingerprints?: ReadonlyMap<AuditIssue, string>,
    skippedAspects?: ReadonlyArray<SkippedAspect>,
  ) => PostPlan;
  readonly postBatch: (
    issues: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
    fingerprints?: ReadonlyMap<AuditIssue, string>,
    skippedAspects?: ReadonlyArray<SkippedAspect>,
  ) => Promise<BatchPostResult>;
}

const markerHashLength = 12;

/**
 * Stable, invisible marker embedded in every posted comment so that
 * repeated runs can recognize and skip issues that were already posted.
 */
export function buildIssueMarker(issue: AuditIssue): string {
  const hash = createHash('sha1')
    .update(
      `${issue.filePath ?? ''}|${issue.line === undefined ? '' : String(issue.line)}|${issue.message}`,
    )
    .digest('hex')
    .slice(0, markerHashLength);
  return `<!-- tech-audit:${hash} -->`;
}

/**
 * Dedupe marker for the skipped-aspects notice, in the same format as `buildIssueMarker` so
 * the platforms' existing-marker scan picks it up. It changes when the set or a reason does,
 * not when the order does: that follows the aspect selection, which differs per run mode.
 */
function buildSkippedAspectsMarker(skippedAspects: ReadonlyArray<SkippedAspect>): string {
  const sortedEntries = skippedAspects
    .map((aspect) => `${aspect.aspectId}:${aspect.reason}`)
    .toSorted((first, second) => first.localeCompare(second, 'en'));

  const hash = createHash('sha1')
    .update(`skipped-aspects|${sortedEntries.join('|')}`)
    .digest('hex')
    .slice(0, markerHashLength);
  return `<!-- tech-audit:${hash} -->`;
}

/**
 * Every selected aspect that did not run completely, for the PR notice: the skipped ones, the
 * ones that threw or timed out (`failedAspects`), whose reason is marked as a failure, and the
 * ones whose AI analysis is incomplete (a skipped chunk or a truncated response).
 */
export function toUnrunAspects(
  result: Pick<AuditResult, 'failedAspects' | 'skippedAspects'> &
    Partial<Pick<AuditResult, 'aspects'>>,
): ReadonlyArray<SkippedAspect> {
  return [
    ...(result.failedAspects ?? []).map((aspect) => ({
      aspectId: aspect.aspectId,
      aspectName: aspect.aspectName,
      reason: `failed — ${aspect.reason}`,
    })),
    ...(result.skippedAspects ?? []),
    ...(result.aspects ?? [])
      .filter((aspect) => isCoverageIncomplete(aspect.aiCoverage))
      .map((aspect) => ({
        aspectId: aspect.aspectId,
        aspectName: aspect.aspectName,
        reason: `partial AI analysis — ${describeCoverageGaps(aspect.aiCoverage) ?? 'incomplete'}`,
      })),
  ];
}

/** Summary comment listing the aspects that were selected but did not run, with the reason. */
export function formatSkippedAspectsCommentBody(
  skippedAspects: ReadonlyArray<SkippedAspect>,
): string {
  return [
    `> ⏭️ ${String(skippedAspects.length)} aspect(s) did not run or ran only partially, so this review is partial. Aspects that did not run are not included in the score.`,
    '',
    ...skippedAspects.map((aspect) => `- **${aspect.aspectName}**: ${aspect.reason}`),
    '',
    buildSkippedAspectsMarker(skippedAspects),
  ].join('\n');
}

/**
 * Invisible marker embedding an issue's baseline/false-positive fingerprint
 * (see `computeIssueFingerprint`) in its posted comment, so a reply (or, on GitHub,
 * a 👎 reaction) marking the issue as a false positive can be traced back to the
 * exact fingerprint to suppress — independent of `buildIssueMarker`'s dedupe
 * hash, which uses a different, line-sensitive algorithm.
 */
export function buildFalsePositiveMarker(fingerprint: string): string {
  return `<!-- tech-audit-fp:${fingerprint} -->`;
}

const issueMarkerPattern = /<!-- tech-audit:[a-f0-9]{12} -->/g;
const falsePositiveMarkerPattern = /<!-- tech-audit-fp:([a-zA-Z0-9_-]+) -->/;
const falsePositiveReplyPattern = /\/tech-audit\s+false-positive:\s*(.+)/i;

/** Collects every `buildIssueMarker` marker found in the given comment bodies. */
export function extractIssueMarkers(bodies: Iterable<string>): ReadonlySet<string> {
  const markers = new Set<string>();
  for (const body of bodies) {
    for (const match of body.matchAll(issueMarkerPattern)) {
      markers.add(match[0]);
    }
  }
  return markers;
}

/** The fingerprint embedded by `buildFalsePositiveMarker` in a comment body, if any. */
export function matchFalsePositiveFingerprint(body: string): string | undefined {
  return falsePositiveMarkerPattern.exec(body)?.[1];
}

/** The trimmed reason of a `/tech-audit false-positive: <reason>` reply, if any. */
export function matchFalsePositiveReason(body: string): string | undefined {
  return falsePositiveReplyPattern.exec(body)?.[1]?.trim();
}

const severityEmoji: Readonly<Record<Severity, string>> = {
  critical: '🔴',
  high: '🟠',
  medium: '🟡',
  low: '🔵',
  info: 'ℹ️',
};

/**
 * Renders a confidence suffix, but only for explicit non-default values. Issues
 * without a confidence (or with the assumed-default `medium`) render nothing.
 */
function formatConfidenceSuffix(confidence: Confidence | undefined): string {
  if (confidence === undefined || confidence === 'medium') {
    return '';
  }
  return ` _(confidence: ${confidence})_`;
}

function formatLocation(issue: AuditIssue): string | undefined {
  if (issue.filePath === undefined) return undefined;
  return issue.line === undefined ? issue.filePath : `${issue.filePath}:${String(issue.line)}`;
}

/** Platform-specific details of how an issue comment is rendered. */
export interface PrCommentFormat {
  readonly buildPermalink: (filePath: string, line?: number) => string;
  /** How a reader can mark the issue as a false positive, shown in the comment footer. */
  readonly falsePositiveHint: string;
  /** Whether inline comments may use a one-click ```suggestion block (GitHub only). */
  readonly canUseSuggestionBlocks: boolean;
}

const maxMessageLength = 300;
const maxDetailsLength = 2000;
const maxRecommendationLength = 2000;

interface SanitizedIssueText {
  readonly message: string;
  readonly details: string | undefined;
  readonly recommendation: string | undefined;
}

/**
 * Issue text can be AI output or quote PR-controlled content, so it is sanitised before it is
 * posted: no raw HTML, no `@mentions`, bounded length.
 */
function sanitizeIssueText(issue: AuditIssue): SanitizedIssueText {
  return {
    message: sanitizeCommentText(issue.message, { maxLength: maxMessageLength }),
    details:
      issue.details === undefined
        ? undefined
        : sanitizeCommentText(issue.details, { maxLength: maxDetailsLength }),
    recommendation:
      issue.recommendation === undefined
        ? undefined
        : sanitizeCommentText(issue.recommendation, { maxLength: maxRecommendationLength }),
  };
}

function getIssueLineContent(issue: AuditIssue): string | undefined {
  const issueLine = issue.codeContext?.lines.find((contextLine) => contextLine.isIssueLine);
  return issueLine?.content ?? issue.snippet;
}

/**
 * A `suggestion` block is only safe when the fix replaces exactly the
 * line the comment is anchored to, so require an exact content match.
 */
function canUseSuggestionBlock(issue: AuditIssue, fix: FixSuggestion): boolean {
  const issueLineContent = getIssueLineContent(issue);
  return (
    issueLineContent !== undefined &&
    !fix.originalCode.includes('\n') &&
    fix.originalCode.trim() === issueLineContent.trim()
  );
}

function formatFixLines(
  issue: AuditIssue,
  fix: FixSuggestion,
  shouldUseSuggestionBlock: boolean,
): Array<string> {
  const explanation = sanitizeCommentText(fix.explanation, { maxLength: maxDetailsLength });
  const lines: Array<string> = ['', `💡 **Suggested fix:** ${explanation}`];

  if (shouldUseSuggestionBlock && canUseSuggestionBlock(issue, fix)) {
    lines.push('', formatCodeFence(fix.suggestedCode, 'suggestion'));
    return lines;
  }

  const language = issue.filePath === undefined ? '' : getLanguageFromFilePath(issue.filePath);
  lines.push(
    '',
    '**Before:**',
    formatCodeFence(fix.originalCode, language),
    '',
    '**After:**',
    formatCodeFence(fix.suggestedCode, language),
  );
  return lines;
}

function formatCodeContextLines(issue: AuditIssue): Array<string> {
  const language = issue.filePath === undefined ? '' : getLanguageFromFilePath(issue.filePath);

  if (issue.codeContext !== undefined && issue.codeContext.lines.length > 0) {
    const contextContent = issue.codeContext.lines
      .map((contextLine) => contextLine.content)
      .join('\n');
    return ['', formatCodeFence(contextContent, language)];
  }
  if (issue.snippet !== undefined) {
    return ['', formatCodeFence(issue.snippet, language)];
  }
  return [];
}

/** The second model's verdict with its AI-written reason (and configured name) sanitised. */
function sanitizeConsensus(consensus: IssueConsensus): IssueConsensus {
  return {
    ...consensus,
    verifier: sanitizeCommentText(consensus.verifier),
    ...(consensus.reason === undefined ? {} : { reason: sanitizeCommentText(consensus.reason) }),
  };
}

/**
 * A copy of the result whose aspect and issue text (AI output, or quotes of PR-controlled
 * content) is sanitised, for building the Markdown report that is posted to the PR. Fields are
 * cleaned before the report is assembled, so the report's own markup stays intact while
 * markup in model output cannot imitate or collapse it.
 */
export function sanitizeResultForComment(result: AuditResult): AuditResult {
  return {
    ...result,
    aspects: result.aspects.map((aspect) => ({
      ...aspect,
      summary: sanitizeCommentText(aspect.summary),
      details: sanitizeCommentText(aspect.details),
      issues: aspect.issues.map((issue): AuditIssue => {
        const text = sanitizeIssueText(issue);
        return {
          ...issue,
          message: text.message,
          ...(text.details === undefined ? {} : { details: text.details }),
          ...(text.recommendation === undefined ? {} : { recommendation: text.recommendation }),
          ...(issue.consensus === undefined
            ? {}
            : { consensus: sanitizeConsensus(issue.consensus) }),
        };
      }),
    })),
  };
}

/** Body of an inline or file-level comment for a single issue. */
export function formatInlineCommentBody(
  issue: AuditIssue,
  format: PrCommentFormat,
  fix?: FixSuggestion,
  fingerprint?: string,
): string {
  const emoji = severityEmoji[issue.severity];
  // The verifier's reason is AI text, so it is sanitised like the issue text.
  const confidence = `${formatConfidenceSuffix(issue.confidence)}${sanitizeCommentText(formatConsensusNote(issue))}`;
  const location = formatLocation(issue);
  const text = sanitizeIssueText(issue);
  const header =
    location === undefined
      ? `${emoji} **[${issue.severity.toUpperCase()}]**${confidence} ${text.message}`
      : `${emoji} **[${issue.severity.toUpperCase()}]**${confidence} ${text.message} — ${formatInlineCode(location)}`;

  const lines: Array<string> = [header];

  if (text.details !== undefined) {
    lines.push('', `**Details:** ${text.details}`);
  }
  if (text.recommendation !== undefined) {
    lines.push('', `> 💡 **Recommendation:** ${text.recommendation}`);
  }

  if (fix === undefined) {
    lines.push(...formatCodeContextLines(issue));
  } else {
    lines.push(...formatFixLines(issue, fix, format.canUseSuggestionBlocks));
  }

  if (issue.filePath !== undefined) {
    lines.push('', `🔗 ${format.buildPermalink(issue.filePath, issue.line)}`);
  }

  lines.push(
    '',
    `*Posted by tech-audit-tool 🤖 — ${format.falsePositiveHint} to suppress this issue in future runs*`,
    buildIssueMarker(issue),
  );
  if (fingerprint !== undefined) {
    lines.push(buildFalsePositiveMarker(fingerprint));
  }
  return lines.join('\n');
}

/** Section for a single issue in a summary (outside-the-diff) comment. */
export function formatSummaryIssueBody(
  issue: AuditIssue,
  format: PrCommentFormat,
  fix?: FixSuggestion,
  fingerprint?: string,
): string {
  const emoji = severityEmoji[issue.severity];
  // The verifier's reason is AI text, so it is sanitised like the issue text.
  const confidence = `${formatConfidenceSuffix(issue.confidence)}${sanitizeCommentText(formatConsensusNote(issue))}`;
  const text = sanitizeIssueText(issue);
  const lines: Array<string> = [
    `### ${emoji} [${issue.severity.toUpperCase()}]${confidence} ${text.message}`,
  ];

  if (issue.filePath !== undefined) {
    // A bare permalink on its own line is auto-rendered by GitHub as an embedded code snippet
    lines.push(
      '',
      `📍 ${formatInlineCode(formatLocation(issue) ?? issue.filePath)}`,
      '',
      format.buildPermalink(issue.filePath, issue.line),
    );
  }
  if (text.details !== undefined) {
    lines.push('', `**Details:** ${text.details}`);
  }
  if (text.recommendation !== undefined) {
    lines.push('', `> 💡 **Recommendation:** ${text.recommendation}`);
  }

  const codeLines = formatCodeContextLines(issue);
  if (codeLines.length > 0 && issue.filePath === undefined) {
    lines.push(...codeLines);
  }

  if (fix !== undefined) {
    lines.push(...formatFixLines(issue, fix, false));
  }

  lines.push('', buildIssueMarker(issue));
  if (fingerprint !== undefined) {
    lines.push(buildFalsePositiveMarker(fingerprint));
  }
  return lines.join('\n');
}

/** Wraps a full Markdown audit report in a collapsible block for posting as a PR comment. */
export function formatReportCommentBody(title: string, markdown: string): string {
  return `<details>\n<summary><b>🤖 Tech Audit Report: ${title}</b></summary>\n\n${markdown}\n</details>`;
}

export interface RenderedComment<IssueType extends AuditIssue> {
  readonly issue: IssueType;
  readonly body: string;
}

/** Comment bodies rendered by the inline poster, grouped by placement, ready to publish. */
export interface RenderedComments {
  readonly inline: ReadonlyArray<RenderedComment<InlineableIssue>>;
  readonly fileLevel: ReadonlyArray<RenderedComment<FileLevelIssue>>;
  /** One body per summary comment (a single bundled body, or one per issue). */
  readonly summary: ReadonlyArray<string>;
}

/**
 * How issues outside the diff are reported:
 * - 'bundled': one comment listing all of them (GitHub, where summary comments are not
 *   repliable per issue anyway)
 * - 'perIssue': one comment per issue, so a false-positive reply on it resolves to exactly
 *   one `tech-audit-fp:<fingerprint>` marker instead of whichever one a regex matched first
 */
export type SummaryStyle = 'bundled' | 'perIssue';

/** Everything the shared inline poster needs from one platform for one PR. */
export interface PrPlatformAdapter {
  /** Changed files mapped to the new-side line numbers that are part of the diff. */
  readonly diffLines: ReadonlyMap<string, ReadonlySet<number>>;
  readonly existingMarkers: ReadonlySet<string>;
  readonly format: PrCommentFormat;
  /** False when line-positioned comments cannot be created (e.g. missing GitLab diff refs). */
  readonly canPostPositionedComments: boolean;
  readonly summaryStyle: SummaryStyle;
  /** How the platform names a change request in comment text: 'PR' or 'MR'. */
  readonly changeRequestLabel: string;
  /** Plan target for summary comments (per-issue summaries use the issue's file when set). */
  readonly summaryTarget: string;
  readonly publish: (comments: RenderedComments) => Promise<void>;
}

interface CategorizedIssues {
  readonly inlineIssues: ReadonlyArray<InlineableIssue>;
  readonly fileLevelIssues: ReadonlyArray<FileLevelIssue>;
  readonly summaryIssues: ReadonlyArray<AuditIssue>;
  readonly skippedAlreadyPosted: number;
}

interface PlannedSummary {
  readonly target: string;
  readonly body: string;
}

function isInlineableIssue(issue: AuditIssue): issue is InlineableIssue {
  return issue.filePath !== undefined && issue.line !== undefined;
}

function hasFilePath(issue: AuditIssue): issue is FileLevelIssue {
  return issue.filePath !== undefined;
}

export function createInlinePoster(adapter: PrPlatformAdapter): InlinePoster {
  const { diffLines, existingMarkers, format } = adapter;

  function getPlacement(issue: AuditIssue): CommentPlacement {
    if (issue.filePath === undefined || !diffLines.has(issue.filePath)) return 'summary';
    const isOnDiffLine =
      issue.line !== undefined && diffLines.get(issue.filePath)?.has(issue.line) === true;
    return isOnDiffLine && adapter.canPostPositionedComments ? 'inline' : 'file';
  }

  function isAlreadyPosted(issue: AuditIssue): boolean {
    return existingMarkers.has(buildIssueMarker(issue));
  }

  function categorizeIssues(issues: ReadonlyArray<AuditIssue>): CategorizedIssues {
    const newIssues = issues.filter((issue) => !isAlreadyPosted(issue));
    return {
      inlineIssues: newIssues.filter(
        (issue): issue is InlineableIssue =>
          isInlineableIssue(issue) && getPlacement(issue) === 'inline',
      ),
      fileLevelIssues: newIssues.filter(
        (issue): issue is FileLevelIssue => hasFilePath(issue) && getPlacement(issue) === 'file',
      ),
      summaryIssues: newIssues.filter((issue) => getPlacement(issue) === 'summary'),
      skippedAlreadyPosted: issues.length - newIssues.length,
    };
  }

  function renderSummaries(
    issues: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
    fingerprints?: ReadonlyMap<AuditIssue, string>,
  ): ReadonlyArray<PlannedSummary> {
    if (issues.length === 0) return [];
    const diffName = `${adapter.changeRequestLabel} diff`;

    if (adapter.summaryStyle === 'bundled') {
      const sections = issues
        .map((issue) =>
          formatSummaryIssueBody(issue, format, fixes?.get(issue), fingerprints?.get(issue)),
        )
        .join('\n\n---\n\n');
      return [
        {
          target: adapter.summaryTarget,
          body: `> ⚠️ ${String(issues.length)} issue(s) are outside the ${diffName} and could not be posted as inline comments:\n\n${sections}`,
        },
      ];
    }

    return issues.map((issue) => ({
      target: issue.filePath ?? adapter.summaryTarget,
      body: `> ⚠️ This issue is outside the ${diffName} and could not be posted as an inline comment:\n\n${formatSummaryIssueBody(issue, format, fixes?.get(issue), fingerprints?.get(issue))}`,
    }));
  }

  function renderSkippedAspectsNotice(
    skippedAspects: ReadonlyArray<SkippedAspect> | undefined,
  ): PlannedSummary | undefined {
    if (skippedAspects === undefined || skippedAspects.length === 0) return undefined;
    if (existingMarkers.has(buildSkippedAspectsMarker(skippedAspects))) return undefined;
    return {
      target: adapter.summaryTarget,
      body: formatSkippedAspectsCommentBody(skippedAspects),
    };
  }

  function render(
    issues: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
    fingerprints?: ReadonlyMap<AuditIssue, string>,
    skippedAspects?: ReadonlyArray<SkippedAspect>,
  ): {
    readonly categorized: CategorizedIssues;
    readonly comments: RenderedComments;
    readonly summaries: ReadonlyArray<PlannedSummary>;
    readonly hasSkippedAspectsNotice: boolean;
  } {
    const categorized = categorizeIssues(issues);
    function renderIssue<IssueType extends AuditIssue>(
      issue: IssueType,
    ): RenderedComment<IssueType> {
      return {
        issue,
        body: formatInlineCommentBody(issue, format, fixes?.get(issue), fingerprints?.get(issue)),
      };
    }
    const skippedAspectsNotice = renderSkippedAspectsNotice(skippedAspects);
    const summaries = [
      ...renderSummaries(categorized.summaryIssues, fixes, fingerprints),
      ...(skippedAspectsNotice === undefined ? [] : [skippedAspectsNotice]),
    ];
    return {
      categorized,
      summaries,
      hasSkippedAspectsNotice: skippedAspectsNotice !== undefined,
      comments: {
        inline: categorized.inlineIssues.map((issue) => renderIssue(issue)),
        fileLevel: categorized.fileLevelIssues.map((issue) => renderIssue(issue)),
        summary: summaries.map((summary) => summary.body),
      },
    };
  }

  return {
    getPlacement,
    isAlreadyPosted,

    renderPlan(issues, fixes, fingerprints, skippedAspects): PostPlan {
      const { categorized, comments, summaries } = render(
        issues,
        fixes,
        fingerprints,
        skippedAspects,
      );
      return {
        comments: [
          ...comments.inline.map(({ issue, body }) => ({
            placement: 'inline' as const,
            target: `${issue.filePath}:${String(issue.line)}`,
            body,
          })),
          ...comments.fileLevel.map(({ issue, body }) => ({
            placement: 'file' as const,
            target: issue.filePath,
            body,
          })),
          ...summaries.map(({ target, body }) => ({ placement: 'summary' as const, target, body })),
        ],
        skippedAlreadyPosted: categorized.skippedAlreadyPosted,
      };
    },

    async postBatch(issues, fixes, fingerprints, skippedAspects): Promise<BatchPostResult> {
      const { categorized, comments, hasSkippedAspectsNotice } = render(
        issues,
        fixes,
        fingerprints,
        skippedAspects,
      );
      await adapter.publish(comments);
      return {
        postedInline: categorized.inlineIssues.length,
        postedFileLevel: categorized.fileLevelIssues.length,
        postedSummary: categorized.summaryIssues.length,
        skippedAlreadyPosted: categorized.skippedAlreadyPosted,
        ...(hasSkippedAspectsNotice ? { hasPostedSkippedAspectsNotice: true } : {}),
      };
    },
  };
}

export interface SequentialPublisher {
  readonly postInline: (issue: InlineableIssue, body: string) => Promise<void>;
  readonly postFileLevel: (issue: FileLevelIssue, body: string) => Promise<void>;
  readonly postGeneral: (body: string) => Promise<void>;
}

/**
 * Publishes rendered comments one request at a time — inline first, then file-level,
 * then summary — for platforms without a batched review API.
 */
export async function publishSequentially(
  comments: RenderedComments,
  publisher: SequentialPublisher,
): Promise<void> {
  for (const { issue, body } of comments.inline) {
    await publisher.postInline(issue, body);
  }
  for (const { issue, body } of comments.fileLevel) {
    await publisher.postFileLevel(issue, body);
  }
  for (const body of comments.summary) {
    await publisher.postGeneral(body);
  }
}

/** The platform-specific parts a PR reporter is built from. */
export interface PrPlatform<TokenType> {
  readonly getPullRequestUrl: (pullRequestNumber: string, projectRoot?: string) => Promise<string>;
  /** Posts a full Markdown audit report as a single PR comment. */
  readonly postReport: (
    markdownReport: string,
    projectName: string,
    token: TokenType,
    pullRequestNumber: string,
    projectRoot?: string,
  ) => Promise<void>;
  readonly createAdapter: (
    token: TokenType,
    pullRequestNumber: string,
    projectRoot: string | undefined,
  ) => Promise<PrPlatformAdapter>;
}

export interface PrReporter<TokenType> {
  readonly getPullRequestUrl: (pullRequestNumber: string, projectRoot?: string) => Promise<string>;
  readonly postComment: (
    result: AuditResult,
    token: TokenType,
    pullRequestNumber: string,
    projectRoot?: string,
    config?: AuditConfig,
  ) => Promise<void>;
  readonly createInlinePoster: (
    token: TokenType,
    pullRequestNumber: string,
    projectRoot: string | undefined,
  ) => Promise<InlinePoster>;
  readonly postInlineComments: (
    result: AuditResult,
    token: TokenType,
    pullRequestNumber: string,
    projectRoot: string | undefined,
    issuesToPost: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
    fingerprints?: ReadonlyMap<AuditIssue, string>,
  ) => Promise<BatchPostResult>;
}

export function createPrReporter<TokenType>(
  platform: PrPlatform<TokenType>,
): PrReporter<TokenType> {
  async function createPoster(
    token: TokenType,
    pullRequestNumber: string,
    projectRoot: string | undefined,
  ): Promise<InlinePoster> {
    return createInlinePoster(await platform.createAdapter(token, pullRequestNumber, projectRoot));
  }

  return {
    getPullRequestUrl: platform.getPullRequestUrl,

    async postComment(result, token, pullRequestNumber, projectRoot, config): Promise<void> {
      const markdownReport = reportGenerator.generateMarkdown(
        sanitizeResultForComment(result),
        config,
      );
      await platform.postReport(
        markdownReport,
        result.projectName,
        token,
        pullRequestNumber,
        projectRoot,
      );
    },

    createInlinePoster: createPoster,

    async postInlineComments(
      result,
      token,
      pullRequestNumber,
      projectRoot,
      issuesToPost,
      fixes,
      fingerprints,
    ): Promise<BatchPostResult> {
      const skippedAspects = toUnrunAspects(result);
      if (issuesToPost.length === 0 && skippedAspects.length === 0) {
        return { postedInline: 0, postedFileLevel: 0, postedSummary: 0, skippedAlreadyPosted: 0 };
      }
      const poster = await createPoster(token, pullRequestNumber, projectRoot);
      return poster.postBatch(issuesToPost, fixes, fingerprints, skippedAspects);
    },
  };
}
