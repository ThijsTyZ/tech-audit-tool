import { exec } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';

import { reportGenerator } from '../core/ReportGenerator';
import {
  type AuditConfig,
  type AuditIssue,
  type AuditResult,
  type Confidence,
  type FixSuggestion,
  type Severity,
} from '../types';
import { getLanguageFromFilePath } from '../utils/languageDetection';

const execAsync = promisify(exec);

interface InlineableIssue extends AuditIssue {
  readonly filePath: string;
  readonly line: number;
}

interface GitHubReviewComment {
  readonly path: string;
  readonly line: number;
  readonly body: string;
}

interface GitHubCreateReviewBody {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub API field name
  readonly commit_id: string;
  readonly body?: string;
  readonly event: 'COMMENT';
  readonly comments: ReadonlyArray<GitHubReviewComment>;
}

interface GitHubPrResponse {
  readonly head: { readonly sha: string };
}

interface GitHubPrFile {
  readonly filename: string;
  readonly patch?: string;
}

function parseDiffValidLines(patch: string): ReadonlySet<number> {
  const validLines = new Set<number>();
  let currentLine = 0;

  for (const line of patch.split('\n')) {
    const hunkHeader = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunkHeader) {
      currentLine = Number(hunkHeader[1]) - 1;
      continue;
    }
    if (line.startsWith('+') || line.startsWith(' ')) {
      currentLine++;
      validLines.add(currentLine);
    }
  }

  return validLines;
}

async function fetchPrDiffLines(
  owner: string,
  repo: string,
  pullRequestNumber: string,
  token: string,
): Promise<ReadonlyMap<string, ReadonlySet<number>>> {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullRequestNumber}/files`;
  const response = await fetch(apiUrl, {
    headers: {
      Accept: 'application/vnd.github.v3+json',
      Authorization: `token ${token}`,
      'User-Agent': 'tech-audit-tool',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Failed to fetch PR files: ${response.status} ${response.statusText} - ${errorText}`,
    );
  }

  const files = (await response.json()) as ReadonlyArray<GitHubPrFile>;
  const result = new Map<string, ReadonlySet<number>>();

  for (const file of files) {
    if (file.patch === undefined) {
      // Binary files or files without a patch — no valid lines
      result.set(file.filename, new Set());
    } else {
      result.set(file.filename, parseDiffValidLines(file.patch));
    }
  }

  return result;
}

function isInlineableIssue(issue: AuditIssue): issue is InlineableIssue {
  return issue.filePath !== undefined && issue.line !== undefined;
}

const markerHashLength = 12;

/**
 * Stable, invisible marker embedded in every posted comment so that
 * repeated runs can recognize and skip issues that were already posted.
 */
export function buildIssueMarker(issue: AuditIssue): string {
  // eslint-disable-next-line sonarjs/hashing -- non-cryptographic use: stable dedupe fingerprint
  const hash = createHash('sha1')
    .update(
      `${issue.filePath ?? ''}|${issue.line === undefined ? '' : String(issue.line)}|${issue.message}`,
    )
    .digest('hex')
    .slice(0, markerHashLength);
  return `<!-- tech-audit:${hash} -->`;
}

const falsePositiveMarkerPattern = /<!-- tech-audit-fp:([a-f0-9]+) -->/;

/**
 * Invisible marker embedding an issue's baseline/false-positive fingerprint
 * (see `computeIssueFingerprint`) in its posted comment, so a reply or a 👎
 * reaction marking the issue as a false positive can be traced back to the
 * exact fingerprint to suppress — independent of `buildIssueMarker`'s dedupe
 * hash, which uses a different, line-sensitive algorithm.
 */
export function buildFalsePositiveMarker(fingerprint: string): string {
  return `<!-- tech-audit-fp:${fingerprint} -->`;
}

const commentsPerPage = 100;
const maxCommentPages = 3;

async function fetchCommentBodies(apiUrl: string, token: string): Promise<ReadonlyArray<string>> {
  const bodies: Array<string> = [];

  for (let page = 1; page <= maxCommentPages; page++) {
    const response = await fetch(
      `${apiUrl}?per_page=${String(commentsPerPage)}&page=${String(page)}`,
      {
        headers: {
          Accept: 'application/vnd.github.v3+json',
          Authorization: `token ${token}`,
          'User-Agent': 'tech-audit-tool',
        },
      },
    );

    // Dedupe is best-effort — never fail the run because comments could not be listed
    if (!response.ok) break;

    const comments = (await response.json()) as ReadonlyArray<{ readonly body?: string }>;
    for (const comment of comments) {
      if (comment.body !== undefined) {
        bodies.push(comment.body);
      }
    }
    if (comments.length < commentsPerPage) break;
  }

  return bodies;
}

async function fetchExistingMarkers(
  owner: string,
  repo: string,
  pullRequestNumber: string,
  token: string,
): Promise<ReadonlySet<string>> {
  const endpoints = [
    `https://api.github.com/repos/${owner}/${repo}/pulls/${pullRequestNumber}/comments`,
    `https://api.github.com/repos/${owner}/${repo}/issues/${pullRequestNumber}/comments`,
  ];

  const markers = new Set<string>();
  for (const endpoint of endpoints) {
    try {
      const bodies = await fetchCommentBodies(endpoint, token);
      for (const body of bodies) {
        for (const match of body.matchAll(/<!-- tech-audit:[a-f0-9]+ -->/g)) {
          markers.add(match[0]);
        }
      }
    } catch {
      // Best-effort: posting duplicates is preferable to failing the run
    }
  }

  return markers;
}

interface GitHubComment {
  readonly id: number;
  readonly body?: string;
  readonly user?: { readonly login?: string };
  // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub API field name
  readonly in_reply_to_id?: number;
}

async function fetchComments(apiUrl: string, token: string): Promise<ReadonlyArray<GitHubComment>> {
  const comments: Array<GitHubComment> = [];

  for (let page = 1; page <= maxCommentPages; page++) {
    const response = await fetch(
      `${apiUrl}?per_page=${String(commentsPerPage)}&page=${String(page)}`,
      {
        headers: {
          Accept: 'application/vnd.github.v3+json',
          Authorization: `token ${token}`,
          'User-Agent': 'tech-audit-tool',
        },
      },
    );

    // Best-effort: ingestion failing must never block posting new comments
    if (!response.ok) break;

    const pageComments = (await response.json()) as ReadonlyArray<GitHubComment>;
    comments.push(...pageComments);
    if (pageComments.length < commentsPerPage) break;
  }

  return comments;
}

export interface FalsePositiveMark {
  readonly fingerprint: string;
  readonly reason: string;
  readonly markedBy: string;
}

const falsePositiveReplyPattern = /\/tech-audit\s+false-positive:\s*(.+)/i;

/**
 * Scans already-fetched PR comments for replies matching the
 * `/tech-audit false-positive: <reason>` convention, and resolves each reply
 * back to the fingerprint embedded (via `buildFalsePositiveMarker`) in the
 * comment it replies to. Only inline/file-level review comments carry
 * `in_reply_to_id`, so this only covers issues posted that way — summary
 * comments (single top-level comment per aspect) are not repliable to a
 * specific issue on GitHub's API and are out of scope.
 *
 * See also `findFalsePositiveReactionMarks` for the 👎-reaction equivalent of
 * this convention, and `collectFalsePositiveMarks` for the combined,
 * single-fetch entry point both are normally used through.
 */
function findFalsePositiveReplyMarks(
  comments: ReadonlyArray<GitHubComment>,
): ReadonlyArray<FalsePositiveMark> {
  const commentsById = new Map(comments.map((comment) => [comment.id, comment]));
  const marks: Array<FalsePositiveMark> = [];

  for (const comment of comments) {
    if (comment.in_reply_to_id === undefined || comment.body === undefined) continue;

    const replyMatch = falsePositiveReplyPattern.exec(comment.body);
    if (!replyMatch?.[1]) continue;

    const parent = commentsById.get(comment.in_reply_to_id);
    if (parent?.body === undefined) continue;

    const fingerprintMatch = falsePositiveMarkerPattern.exec(parent.body);
    if (!fingerprintMatch?.[1]) continue;

    marks.push({
      fingerprint: fingerprintMatch[1],
      reason: replyMatch[1].trim(),
      markedBy: comment.user?.login ?? 'unknown',
    });
  }

  return marks;
}

interface GitHubReaction {
  readonly id: number;
  readonly content: string;
  readonly user?: { readonly login?: string };
}

// GitHub's literal reaction `content` value for a 👎 (thumbs-down) reaction.
const thumbsDownReactionContent = '-1';

/**
 * Fixed placeholder reason recorded for false positives marked via a 👎
 * reaction, since (unlike the reply convention) there is no free text to
 * extract.
 */
export const falsePositiveReactionReason = 'Marked via 👎 reaction';

async function fetchReactions(
  owner: string,
  repo: string,
  commentId: number,
  token: string,
): Promise<ReadonlyArray<GitHubReaction>> {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/comments/${String(commentId)}/reactions`;
  const response = await fetch(apiUrl, {
    headers: {
      Accept: 'application/vnd.github.v3+json',
      Authorization: `token ${token}`,
      'User-Agent': 'tech-audit-tool',
    },
  });

  // Best-effort: a false-positive mark is only ever suppressed on a later run
  if (!response.ok) return [];

  return (await response.json()) as ReadonlyArray<GitHubReaction>;
}

/**
 * Scans already-fetched PR comments for a 👎 (thumbs-down) reaction, and
 * resolves each reacted comment back to the fingerprint embedded (via
 * `buildFalsePositiveMarker`) in its own body — a lower-friction alternative
 * to the `/tech-audit false-positive: <reason>` reply convention (see
 * `findFalsePositiveReplyMarks`). Since a reaction carries no free text,
 * `falsePositiveReactionReason` is used as a fixed placeholder reason.
 *
 * Only comments that already carry tech-audit-tool's own fingerprint marker
 * are checked, which bounds the otherwise-unavoidable one-request-per-comment
 * reactions lookup to just this tool's own posted comments rather than every
 * comment on the PR. As with replies, summary comments (bundling multiple
 * issues) are not resolvable to one specific issue and are out of scope.
 */
async function findFalsePositiveReactionMarks(
  owner: string,
  repo: string,
  comments: ReadonlyArray<GitHubComment>,
  token: string,
): Promise<ReadonlyArray<FalsePositiveMark>> {
  const marks: Array<FalsePositiveMark> = [];

  // Sequential rather than Promise.all: bounds the burst of requests against
  // GitHub's secondary rate limits when a PR has many marked comments.
  for (const comment of comments) {
    if (comment.body === undefined) continue;
    const fingerprintMatch = falsePositiveMarkerPattern.exec(comment.body);
    if (!fingerprintMatch?.[1]) continue;

    let reactions: ReadonlyArray<GitHubReaction>;
    try {
      reactions = await fetchReactions(owner, repo, comment.id, token);
    } catch {
      // Best-effort: one comment's reactions failing must not drop the rest
      continue;
    }

    for (const reaction of reactions) {
      if (reaction.content !== thumbsDownReactionContent) continue;
      marks.push({
        fingerprint: fingerprintMatch[1],
        reason: falsePositiveReactionReason,
        markedBy: reaction.user?.login ?? 'unknown',
      });
    }
  }

  return marks;
}

/**
 * Resolves the false-positive mark that should be recorded for each
 * fingerprint, when both a reply and a 👎 reaction may have marked the same
 * issue: an explicit reply reason always wins over the reaction's generic
 * placeholder. Marks for different fingerprints are all kept, in the order
 * their fingerprint was first seen (reply marks first).
 */
export function resolveFalsePositiveMarks(
  replyMarks: ReadonlyArray<FalsePositiveMark>,
  reactionMarks: ReadonlyArray<FalsePositiveMark>,
): ReadonlyArray<FalsePositiveMark> {
  const byFingerprint = new Map<string, FalsePositiveMark>();

  // Replies are recorded first and never overwritten below, so an explicit
  // reply reason always takes precedence over a reaction's generic one.
  for (const mark of replyMarks) {
    byFingerprint.set(mark.fingerprint, mark);
  }
  for (const mark of reactionMarks) {
    if (!byFingerprint.has(mark.fingerprint)) {
      byFingerprint.set(mark.fingerprint, mark);
    }
  }

  return [...byFingerprint.values()];
}

/**
 * Fetches a PR's review comments once and scans them for both false-positive
 * conventions — the `/tech-audit false-positive: <reason>` reply and the 👎
 * reaction — combining the results via `resolveFalsePositiveMarks` (reply
 * wins when the same issue got both). Best-effort throughout: any failure to
 * list comments yields an empty result rather than throwing, since a
 * false-positive mark is only ever suppressed on a later run.
 */
export async function collectFalsePositiveMarks(
  owner: string,
  repo: string,
  pullRequestNumber: string,
  token: string,
): Promise<ReadonlyArray<FalsePositiveMark>> {
  let comments: ReadonlyArray<GitHubComment>;
  try {
    comments = await fetchComments(
      `https://api.github.com/repos/${owner}/${repo}/pulls/${pullRequestNumber}/comments`,
      token,
    );
  } catch {
    return [];
  }

  const replyMarks = findFalsePositiveReplyMarks(comments);
  const reactionMarks = await findFalsePositiveReactionMarks(owner, repo, comments, token);
  return resolveFalsePositiveMarks(replyMarks, reactionMarks);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#x27;');
}

async function detectOwnerAndRepo(
  projectRoot?: string,
): Promise<{ readonly owner: string; readonly repo: string }> {
  let owner = '';
  let repo = '';

  try {
    const { stdout } = await execAsync('git config --get remote.origin.url', { cwd: projectRoot });
    const repoUrl = stdout.trim();
    const regex = /github\.com[/:]([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+?)(?:\.git)?$/;
    const match = regex.exec(repoUrl);
    if (match?.[1] && match[2]) {
      owner = match[1];
      repo = match[2];
    }
  } catch {
    // git command failed, will fall back to GITHUB_REPOSITORY below
  }

  if (!owner || !repo) {
    const githubRepository = process.env['GITHUB_REPOSITORY'];
    if (githubRepository) {
      const parts = githubRepository.split('/');
      if (parts.length === 2 && parts[0] && parts[1]) {
        owner = parts[0];
        repo = parts[1];
      }
    }
  }

  if (!owner || !repo) {
    throw new Error('Could not determine GitHub owner/repo from git remote or GITHUB_REPOSITORY.');
  }

  return { owner, repo };
}

async function fetchHeadCommitSha(
  owner: string,
  repo: string,
  pullRequestNumber: string,
  token: string,
): Promise<string> {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullRequestNumber}`;
  const response = await fetch(apiUrl, {
    headers: {
      Accept: 'application/vnd.github.v3+json',
      Authorization: `token ${token}`,
      'User-Agent': 'tech-audit-tool',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Failed to fetch PR info: ${response.status} ${response.statusText} - ${errorText}`,
    );
  }

  const data = (await response.json()) as GitHubPrResponse;
  return data.head.sha;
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

interface RepoContext {
  readonly owner: string;
  readonly repo: string;
  readonly commitSha: string;
}

function buildPermalink(repoContext: RepoContext, filePath: string, line?: number): string {
  const lineAnchor = line === undefined ? '' : `#L${String(line)}`;
  return `https://github.com/${repoContext.owner}/${repoContext.repo}/blob/${repoContext.commitSha}/${filePath}${lineAnchor}`;
}

function formatLocation(issue: AuditIssue): string | undefined {
  if (issue.filePath === undefined) return undefined;
  return issue.line === undefined ? issue.filePath : `${issue.filePath}:${String(issue.line)}`;
}

function getIssueLineContent(issue: AuditIssue): string | undefined {
  const issueLine = issue.codeContext?.lines.find((contextLine) => contextLine.isIssueLine);
  return issueLine?.content ?? issue.snippet;
}

/**
 * A GitHub `suggestion` block is only safe when the fix replaces exactly the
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

function formatFixLines(issue: AuditIssue, fix: FixSuggestion, isInline: boolean): Array<string> {
  const lines: Array<string> = ['', `💡 **Suggested fix:** ${fix.explanation}`];

  if (isInline && canUseSuggestionBlock(issue, fix)) {
    lines.push('', '```suggestion', fix.suggestedCode, '```');
    return lines;
  }

  const language = issue.filePath === undefined ? '' : getLanguageFromFilePath(issue.filePath);
  lines.push(
    '',
    '**Before:**',
    `\`\`\`${language}`,
    fix.originalCode,
    '```',
    '',
    '**After:**',
    `\`\`\`${language}`,
    fix.suggestedCode,
    '```',
  );
  return lines;
}

function formatCodeContextLines(issue: AuditIssue): Array<string> {
  const language = issue.filePath === undefined ? '' : getLanguageFromFilePath(issue.filePath);

  if (issue.codeContext !== undefined && issue.codeContext.lines.length > 0) {
    const contextContent = issue.codeContext.lines
      .map((contextLine) => contextLine.content)
      .join('\n');
    return ['', `\`\`\`${language}`, contextContent, '```'];
  }
  if (issue.snippet !== undefined) {
    return ['', `\`\`\`${language}`, issue.snippet, '```'];
  }
  return [];
}

function formatInlineCommentBody(
  issue: AuditIssue,
  repoContext: RepoContext,
  fix?: FixSuggestion,
  fingerprint?: string,
): string {
  const emoji = severityEmoji[issue.severity];
  const confidence = formatConfidenceSuffix(issue.confidence);
  const location = formatLocation(issue);
  const header =
    location === undefined
      ? `${emoji} **[${issue.severity.toUpperCase()}]**${confidence} ${issue.message}`
      : `${emoji} **[${issue.severity.toUpperCase()}]**${confidence} ${issue.message} — \`${location}\``;

  const lines: Array<string> = [header];

  if (issue.details !== undefined) {
    lines.push('', `**Details:** ${issue.details}`);
  }
  if (issue.recommendation !== undefined) {
    lines.push('', `> 💡 **Recommendation:** ${issue.recommendation}`);
  }

  if (fix === undefined) {
    lines.push(...formatCodeContextLines(issue));
  } else {
    lines.push(...formatFixLines(issue, fix, true));
  }

  if (issue.filePath !== undefined) {
    lines.push('', `🔗 ${buildPermalink(repoContext, issue.filePath, issue.line)}`);
  }

  lines.push(
    '',
    '*Posted by tech-audit-tool 🤖 — reply `/tech-audit false-positive: <reason>` or react with 👎 to suppress this issue in future runs*',
    buildIssueMarker(issue),
  );
  if (fingerprint !== undefined) {
    lines.push(buildFalsePositiveMarker(fingerprint));
  }
  return lines.join('\n');
}

function formatSummaryIssueBody(
  issue: AuditIssue,
  repoContext: RepoContext,
  fix?: FixSuggestion,
  fingerprint?: string,
): string {
  const emoji = severityEmoji[issue.severity];
  const confidence = formatConfidenceSuffix(issue.confidence);
  const lines: Array<string> = [
    `### ${emoji} [${issue.severity.toUpperCase()}]${confidence} ${issue.message}`,
  ];

  if (issue.filePath !== undefined) {
    // A bare permalink on its own line is auto-rendered by GitHub as an embedded code snippet
    lines.push(
      '',
      `📍 \`${formatLocation(issue) ?? issue.filePath}\``,
      '',
      buildPermalink(repoContext, issue.filePath, issue.line),
    );
  }
  if (issue.details !== undefined) {
    lines.push('', `**Details:** ${issue.details}`);
  }
  if (issue.recommendation !== undefined) {
    lines.push('', `> 💡 **Recommendation:** ${issue.recommendation}`);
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

function formatSummaryBody(
  issues: ReadonlyArray<AuditIssue>,
  repoContext: RepoContext,
  fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
  fingerprints?: ReadonlyMap<AuditIssue, string>,
): string {
  const sections = issues
    .map((issue) =>
      formatSummaryIssueBody(issue, repoContext, fixes?.get(issue), fingerprints?.get(issue)),
    )
    .join('\n\n---\n\n');
  return `> ⚠️ ${String(issues.length)} issue(s) are outside the PR diff and could not be posted as inline comments:\n\n${sections}`;
}

async function sendRequest(
  owner: string,
  repo: string,
  markdown: string,
  token: string,
  pullRequestNumber: string,
  projectName = 'Root',
): Promise<void> {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${pullRequestNumber}/comments`;
  const commentBody = `<details>\n<summary><b>🤖 Tech Audit Report: ${escapeHtml(projectName)}</b></summary>\n\n${markdown}\n</details>`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github.v3+json',
      Authorization: `token ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'tech-audit-tool',
    },
    body: JSON.stringify({ body: commentBody }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Failed to post PR comment: ${response.status} ${response.statusText} - ${errorText}`,
    );
  }
}

async function sendFileLevelComment(
  owner: string,
  repo: string,
  pullRequestNumber: string,
  token: string,
  commitSha: string,
  filePath: string,
  body: string,
): Promise<void> {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullRequestNumber}/comments`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github.v3+json',
      Authorization: `token ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'tech-audit-tool',
    },
    // GitHub API field names are snake_case
    body: JSON.stringify({
      commit_id: commitSha,
      path: filePath,
      subject_type: 'file',
      body,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Failed to post file-level comment: ${response.status} ${response.statusText} - ${errorText}`,
    );
  }
}

async function sendInlineReview(
  owner: string,
  repo: string,
  pullRequestNumber: string,
  token: string,
  commitSha: string,
  comments: ReadonlyArray<GitHubReviewComment>,
  fallbackBody?: string,
): Promise<void> {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${pullRequestNumber}/reviews`;

  const reviewBody: GitHubCreateReviewBody = {
    commit_id: commitSha,
    event: 'COMMENT',
    comments,
    ...(fallbackBody === undefined ? {} : { body: fallbackBody }),
  };

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github.v3+json',
      Authorization: `token ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'tech-audit-tool',
    },
    body: JSON.stringify(reviewBody),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Failed to post inline PR review: ${response.status} ${response.statusText} - ${errorText}`,
    );
  }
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

export interface InlinePoster {
  readonly getPlacement: (issue: AuditIssue) => CommentPlacement;
  readonly isAlreadyPosted: (issue: AuditIssue) => boolean;
  readonly renderPlan: (
    issues: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
    fingerprints?: ReadonlyMap<AuditIssue, string>,
  ) => PostPlan;
  readonly postBatch: (
    issues: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
    fingerprints?: ReadonlyMap<AuditIssue, string>,
  ) => Promise<BatchPostResult>;
}

export const githubPrReporter = {
  async getPullRequestUrl(pullRequestNumber: string, projectRoot?: string): Promise<string> {
    const { owner, repo } = await detectOwnerAndRepo(projectRoot);
    return `https://github.com/${owner}/${repo}/pull/${pullRequestNumber}`;
  },

  async postComment(
    result: AuditResult,
    token: string,
    pullRequestNumber: string,
    projectRoot?: string,
    config?: AuditConfig,
  ): Promise<void> {
    const markdownReport = reportGenerator.generateMarkdown(result, config);
    const { owner, repo } = await detectOwnerAndRepo(projectRoot);
    await sendRequest(owner, repo, markdownReport, token, pullRequestNumber, result.projectName);
  },

  async createInlinePoster(
    token: string,
    pullRequestNumber: string,
    projectRoot: string | undefined,
  ): Promise<InlinePoster> {
    const { owner, repo } = await detectOwnerAndRepo(projectRoot);
    const [diffLines, commitSha, existingMarkers] = await Promise.all([
      fetchPrDiffLines(owner, repo, pullRequestNumber, token),
      fetchHeadCommitSha(owner, repo, pullRequestNumber, token),
      fetchExistingMarkers(owner, repo, pullRequestNumber, token),
    ]);
    const repoContext: RepoContext = { owner, repo, commitSha };

    function getPlacement(issue: AuditIssue): CommentPlacement {
      if (issue.filePath === undefined || !diffLines.has(issue.filePath)) return 'summary';
      if (issue.line !== undefined && diffLines.get(issue.filePath)?.has(issue.line) === true) {
        return 'inline';
      }
      return 'file';
    }

    interface CategorizedIssues {
      readonly inlineIssues: ReadonlyArray<InlineableIssue>;
      readonly fileLevelIssues: ReadonlyArray<AuditIssue>;
      readonly summaryIssues: ReadonlyArray<AuditIssue>;
      readonly skippedAlreadyPosted: number;
    }

    function categorizeIssues(issues: ReadonlyArray<AuditIssue>): CategorizedIssues {
      const newIssues = issues.filter((issue) => !existingMarkers.has(buildIssueMarker(issue)));
      return {
        inlineIssues: newIssues.filter(
          (issue): issue is InlineableIssue =>
            isInlineableIssue(issue) && getPlacement(issue) === 'inline',
        ),
        fileLevelIssues: newIssues.filter((issue) => getPlacement(issue) === 'file'),
        summaryIssues: newIssues.filter((issue) => getPlacement(issue) === 'summary'),
        skippedAlreadyPosted: issues.length - newIssues.length,
      };
    }

    return {
      getPlacement,

      isAlreadyPosted(issue: AuditIssue): boolean {
        return existingMarkers.has(buildIssueMarker(issue));
      },

      renderPlan(
        issues: ReadonlyArray<AuditIssue>,
        fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
        fingerprints?: ReadonlyMap<AuditIssue, string>,
      ): PostPlan {
        const { inlineIssues, fileLevelIssues, summaryIssues, skippedAlreadyPosted } =
          categorizeIssues(issues);

        const comments: Array<PlannedComment> = [
          ...inlineIssues.map((issue) => ({
            placement: 'inline' as const,
            target: `${issue.filePath}:${String(issue.line)}`,
            body: formatInlineCommentBody(
              issue,
              repoContext,
              fixes?.get(issue),
              fingerprints?.get(issue),
            ),
          })),
          ...fileLevelIssues.map((issue) => ({
            placement: 'file' as const,
            target: issue.filePath ?? '',
            body: formatInlineCommentBody(
              issue,
              repoContext,
              fixes?.get(issue),
              fingerprints?.get(issue),
            ),
          })),
        ];
        if (summaryIssues.length > 0) {
          comments.push({
            placement: 'summary',
            target: 'PR summary comment',
            body: formatSummaryBody(summaryIssues, repoContext, fixes, fingerprints),
          });
        }

        return { comments, skippedAlreadyPosted };
      },

      async postBatch(
        issues: ReadonlyArray<AuditIssue>,
        fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
        fingerprints?: ReadonlyMap<AuditIssue, string>,
      ): Promise<BatchPostResult> {
        const { inlineIssues, fileLevelIssues, summaryIssues, skippedAlreadyPosted } =
          categorizeIssues(issues);

        const summaryBody =
          summaryIssues.length > 0
            ? formatSummaryBody(summaryIssues, repoContext, fixes, fingerprints)
            : undefined;

        if (inlineIssues.length > 0) {
          const comments: ReadonlyArray<GitHubReviewComment> = inlineIssues.map((issue) => ({
            path: issue.filePath,
            line: issue.line,
            body: formatInlineCommentBody(
              issue,
              repoContext,
              fixes?.get(issue),
              fingerprints?.get(issue),
            ),
          }));
          await sendInlineReview(
            owner,
            repo,
            pullRequestNumber,
            token,
            commitSha,
            comments,
            summaryBody,
          );
        } else if (summaryBody !== undefined) {
          await sendRequest(owner, repo, summaryBody, token, pullRequestNumber);
        }

        for (const issue of fileLevelIssues) {
          if (issue.filePath === undefined) continue;
          await sendFileLevelComment(
            owner,
            repo,
            pullRequestNumber,
            token,
            commitSha,
            issue.filePath,
            formatInlineCommentBody(
              issue,
              repoContext,
              fixes?.get(issue),
              fingerprints?.get(issue),
            ),
          );
        }

        return {
          postedInline: inlineIssues.length,
          postedFileLevel: fileLevelIssues.length,
          postedSummary: summaryIssues.length,
          skippedAlreadyPosted,
        };
      },
    };
  },

  async postInlineComments(
    _result: AuditResult,
    token: string,
    pullRequestNumber: string,
    projectRoot: string | undefined,
    issuesToPost: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
    fingerprints?: ReadonlyMap<AuditIssue, string>,
  ): Promise<BatchPostResult> {
    const emptyResult: BatchPostResult = {
      postedInline: 0,
      postedFileLevel: 0,
      postedSummary: 0,
      skippedAlreadyPosted: 0,
    };
    if (issuesToPost.length === 0) return emptyResult;

    const poster = await this.createInlinePoster(token, pullRequestNumber, projectRoot);
    return poster.postBatch(issuesToPost, fixes, fingerprints);
  },
};
