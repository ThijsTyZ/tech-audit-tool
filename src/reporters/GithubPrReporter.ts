import { exec } from 'node:child_process';
import { promisify } from 'node:util';

import {
  createPrReporter,
  extractIssueMarkers,
  type FalsePositiveMark,
  formatReportCommentBody,
  matchFalsePositiveFingerprint,
  matchFalsePositiveReason,
  type PrReporter,
} from './pr/BasePrReporter';

export {
  type BatchPostResult,
  buildFalsePositiveMarker,
  buildIssueMarker,
  type CommentPlacement,
  type FalsePositiveMark,
  type InlinePoster,
  type PlannedComment,
  type PostPlan,
} from './pr/BasePrReporter';

const execAsync = promisify(exec);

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

    // A review without a body has `body: null` or an empty string
    const comments = (await response.json()) as ReadonlyArray<{ readonly body?: string | null }>;
    for (const comment of comments) {
      if (typeof comment.body === 'string') {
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
    // The first summary body is posted as the review body when there are inline comments
    `https://api.github.com/repos/${owner}/${repo}/pulls/${pullRequestNumber}/reviews`,
  ];

  const markers = new Set<string>();
  for (const endpoint of endpoints) {
    try {
      for (const marker of extractIssueMarkers(await fetchCommentBodies(endpoint, token))) {
        markers.add(marker);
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

    const reason = matchFalsePositiveReason(comment.body);
    if (reason === undefined) continue;

    const parent = commentsById.get(comment.in_reply_to_id);
    if (parent?.body === undefined) continue;

    const fingerprint = matchFalsePositiveFingerprint(parent.body);
    if (!fingerprint) continue;

    marks.push({
      fingerprint,
      reason,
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
    const fingerprint = matchFalsePositiveFingerprint(comment.body);
    if (!fingerprint) continue;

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
        fingerprint,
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

async function sendRequest(
  owner: string,
  repo: string,
  markdown: string,
  token: string,
  pullRequestNumber: string,
  projectName = 'Root',
): Promise<void> {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${pullRequestNumber}/comments`;
  const commentBody = formatReportCommentBody(escapeHtml(projectName), markdown);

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

function buildPermalink(
  owner: string,
  repo: string,
  commitSha: string,
  filePath: string,
  line?: number,
): string {
  const lineAnchor = line === undefined ? '' : `#L${String(line)}`;
  return `https://github.com/${owner}/${repo}/blob/${commitSha}/${filePath}${lineAnchor}`;
}

export const githubPrReporter: PrReporter<string> = createPrReporter({
  async getPullRequestUrl(pullRequestNumber: string, projectRoot?: string): Promise<string> {
    const { owner, repo } = await detectOwnerAndRepo(projectRoot);
    return `https://github.com/${owner}/${repo}/pull/${pullRequestNumber}`;
  },

  async postReport(markdownReport, projectName, token, pullRequestNumber, projectRoot) {
    const { owner, repo } = await detectOwnerAndRepo(projectRoot);
    await sendRequest(owner, repo, markdownReport, token, pullRequestNumber, projectName);
  },

  async createAdapter(token, pullRequestNumber, projectRoot) {
    const { owner, repo } = await detectOwnerAndRepo(projectRoot);
    const [diffLines, commitSha, existingMarkers] = await Promise.all([
      fetchPrDiffLines(owner, repo, pullRequestNumber, token),
      fetchHeadCommitSha(owner, repo, pullRequestNumber, token),
      fetchExistingMarkers(owner, repo, pullRequestNumber, token),
    ]);

    return {
      diffLines,
      existingMarkers,
      format: {
        buildPermalink: (filePath: string, line?: number): string =>
          buildPermalink(owner, repo, commitSha, filePath, line),
        falsePositiveHint: 'reply `/tech-audit false-positive: <reason>` or react with 👎',
        canUseSuggestionBlocks: true,
      },
      canPostPositionedComments: true,
      summaryStyle: 'bundled',
      changeRequestLabel: 'PR',
      summaryTarget: 'PR summary comment',
      async publish(comments): Promise<void> {
        // Bundled summary style yields at most one issue summary body; a skipped-aspects
        // notice may follow it as a separate comment.
        const [summaryBody, ...extraSummaryBodies] = comments.summary;

        if (comments.inline.length > 0) {
          await sendInlineReview(
            owner,
            repo,
            pullRequestNumber,
            token,
            commitSha,
            comments.inline.map(({ issue, body }) => ({
              path: issue.filePath,
              line: issue.line,
              body,
            })),
            summaryBody,
          );
        } else if (summaryBody !== undefined) {
          await sendRequest(owner, repo, summaryBody, token, pullRequestNumber);
        }
        for (const body of extraSummaryBodies) {
          await sendRequest(owner, repo, body, token, pullRequestNumber);
        }

        for (const { issue, body } of comments.fileLevel) {
          await sendFileLevelComment(
            owner,
            repo,
            pullRequestNumber,
            token,
            commitSha,
            issue.filePath,
            body,
          );
        }
      },
    };
  },
});
