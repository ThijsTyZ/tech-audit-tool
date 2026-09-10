import { execFile } from 'node:child_process';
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
import {
  type BitbucketComment,
  type BitbucketRepoContext,
  type BitbucketResolvedToken,
  createBitbucketComment,
  detectBitbucketRepoFromGitRemote,
  fetchBitbucketPrComments,
  fetchBitbucketPrDiffLines,
  fetchBitbucketPullRequestInfo,
} from '../utils/bitbucketApi';
import { getLanguageFromFilePath } from '../utils/languageDetection';

const execFileAsync = promisify(execFile);

/** stdout cap for local `git diff` — Node's ~1MB default overflows on large PR diffs. */
const gitDiffMaxBuffer = 100 * 1024 * 1024;

interface InlineableIssue extends AuditIssue {
  readonly filePath: string;
  readonly line: number;
}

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

export interface FalsePositiveMark {
  readonly fingerprint: string;
  readonly reason: string;
  readonly markedBy: string;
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

const falsePositiveMarkerPattern = /<!-- tech-audit-fp:([a-zA-Z0-9_-]+) -->/;
const issueMarkerPattern = /<!-- tech-audit:[a-f0-9]{12} -->/g;
const falsePositiveReplyPattern = /\/tech-audit\s+false-positive:\s*(.+)/i;

/**
 * Invisible marker embedding an issue's baseline/false-positive fingerprint
 * in its posted comment.
 */
export function buildFalsePositiveMarker(fingerprint: string): string {
  return `<!-- tech-audit-fp:${fingerprint} -->`;
}

const severityEmoji: Readonly<Record<Severity, string>> = {
  critical: '🔴',
  high: '🟠',
  medium: '🟡',
  low: '🔵',
  info: 'ℹ️',
};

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

function buildBitbucketPermalink(
  repoContext: BitbucketRepoContext,
  commitSha: string,
  filePath: string,
  line?: number,
): string {
  const lineFragment = line === undefined ? '' : `#lines-${String(line)}`;
  return `https://bitbucket.org/${repoContext.workspace}/${repoContext.repoSlug}/src/${commitSha}/${filePath}${lineFragment}`;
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

function formatFixLines(issue: AuditIssue, fix: FixSuggestion): Array<string> {
  const language = issue.filePath === undefined ? '' : getLanguageFromFilePath(issue.filePath);
  return [
    '',
    `💡 **Suggested fix:** ${fix.explanation}`,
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
  ];
}

function formatInlineCommentBody(
  issue: AuditIssue,
  repoContext: BitbucketRepoContext,
  commitSha: string,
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
    lines.push(...formatFixLines(issue, fix));
  }

  if (issue.filePath !== undefined) {
    lines.push(
      '',
      `🔗 ${buildBitbucketPermalink(repoContext, commitSha, issue.filePath, issue.line)}`,
    );
  }

  lines.push(
    '',
    '*Posted by tech-audit-tool 🤖 — reply `/tech-audit false-positive: <reason>` to suppress this issue in future runs*',
    buildIssueMarker(issue),
  );
  if (fingerprint !== undefined) {
    lines.push(buildFalsePositiveMarker(fingerprint));
  }
  return lines.join('\n');
}

function formatSummaryIssueBody(
  issue: AuditIssue,
  repoContext: BitbucketRepoContext,
  commitSha: string,
  fix?: FixSuggestion,
  fingerprint?: string,
): string {
  const emoji = severityEmoji[issue.severity];
  const confidence = formatConfidenceSuffix(issue.confidence);
  const lines: Array<string> = [
    `### ${emoji} [${issue.severity.toUpperCase()}]${confidence} ${issue.message}`,
  ];

  if (issue.filePath !== undefined) {
    lines.push(
      '',
      `📍 \`${formatLocation(issue) ?? issue.filePath}\``,
      '',
      buildBitbucketPermalink(repoContext, commitSha, issue.filePath, issue.line),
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
    lines.push(...formatFixLines(issue, fix));
  }

  lines.push('', buildIssueMarker(issue));
  if (fingerprint !== undefined) {
    lines.push(buildFalsePositiveMarker(fingerprint));
  }
  return lines.join('\n');
}

// Posted one per outside-diff issue (never bundled into a single multi-issue comment):
// bundling would embed multiple `tech-audit-fp:<fingerprint>` markers in one comment body,
// and a false-positive reply has no way to say which fingerprint it targets, so it would
// always resolve to whichever marker regex matched first — silently misattributing the
// suppression. One issue per comment keeps the marker (and any false-positive reply to it)
// unambiguous.
function formatOutsideDiffCommentBody(
  issue: AuditIssue,
  repoContext: BitbucketRepoContext,
  commitSha: string,
  fix?: FixSuggestion,
  fingerprint?: string,
): string {
  const issueBody = formatSummaryIssueBody(issue, repoContext, commitSha, fix, fingerprint);
  return `> ⚠️ This issue is outside the PR diff and could not be posted as an inline comment:\n\n${issueBody}`;
}

function isInlineableIssue(issue: AuditIssue): issue is InlineableIssue {
  return issue.filePath !== undefined && issue.line !== undefined;
}

function parseDiffValidLinesFromGitDiff(
  diffOutput: string,
): ReadonlyMap<string, ReadonlySet<number>> {
  const result = new Map<string, Set<number>>();
  let currentFile: string | undefined;
  let currentValidLines = new Set<number>();
  let currentLine = 0;

  for (const line of diffOutput.split('\n')) {
    if (line.startsWith('+++ b/')) {
      if (currentFile !== undefined) {
        result.set(currentFile, currentValidLines);
      }
      currentFile = line.slice(6).trim();
      currentValidLines = new Set<number>();
      continue;
    }
    const hunkHeader = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunkHeader) {
      currentLine = Number(hunkHeader[1]) - 1;
      continue;
    }
    if ((line.startsWith('+') && !line.startsWith('+++')) || line.startsWith(' ')) {
      currentLine++;
      currentValidLines.add(currentLine);
    }
  }

  if (currentFile !== undefined) {
    result.set(currentFile, currentValidLines);
  }

  return result;
}

async function getDiffLines(
  projectRoot: string | undefined,
  repoContext: BitbucketRepoContext,
  prId: number,
  token: BitbucketResolvedToken,
  baseBranch: string | undefined,
  headSha: string | undefined,
): Promise<ReadonlyMap<string, ReadonlySet<number>>> {
  const remote = await fetchBitbucketPrDiffLines(
    repoContext.workspace,
    repoContext.repoSlug,
    prId,
    token,
  );
  if (remote.size > 0) {
    return remote;
  }

  // Fallback: local git diff, if a checkout is present
  if (projectRoot) {
    const targetRef = baseBranch ? `origin/${baseBranch}` : 'origin/main';
    const sourceRef = headSha && headSha.length > 0 && headSha !== 'HEAD' ? headSha : 'HEAD';
    const diffArgumentSets: ReadonlyArray<ReadonlyArray<string>> = [
      ['diff', '-U0', `${targetRef}...${sourceRef}`],
      ...(baseBranch ? [['diff', '-U0', `${baseBranch}...${sourceRef}`]] : []),
      ['diff', '-U0', 'HEAD~1...HEAD'],
    ];

    for (const commandArguments of diffArgumentSets) {
      try {
        // execFile (no shell) — targetRef/baseBranch/sourceRef come from the PR API
        // and must never be interpolated into a shell command string.
        const { stdout } = await execFileAsync('git', commandArguments, {
          cwd: projectRoot,
          maxBuffer: gitDiffMaxBuffer,
        });
        if (stdout.trim().length > 0) {
          return parseDiffValidLinesFromGitDiff(stdout);
        }
      } catch {
        // Try next diff command
      }
    }
  }

  return new Map();
}

export function extractExistingMarkers(
  comments: ReadonlyArray<BitbucketComment>,
): ReadonlySet<string> {
  const markers = new Set<string>();
  for (const comment of comments) {
    const body = comment.content?.raw;
    if (!body) continue;
    for (const match of body.matchAll(issueMarkerPattern)) {
      markers.add(match[0]);
    }
  }
  return markers;
}

export function findFalsePositiveMarksFromComments(
  comments: ReadonlyArray<BitbucketComment>,
): ReadonlyArray<FalsePositiveMark> {
  const marks: Array<FalsePositiveMark> = [];

  for (const comment of comments) {
    const body = comment.content?.raw;
    if (!body) continue;

    const fingerprintMatch = falsePositiveMarkerPattern.exec(body);
    if (!fingerprintMatch?.[1]) continue;

    for (const candidate of comments) {
      if (candidate.parent?.id !== comment.id || candidate.id === comment.id) continue;
      const replyBody = candidate.content?.raw;
      if (!replyBody) continue;

      const replyMatch = falsePositiveReplyPattern.exec(replyBody);
      if (replyMatch?.[1]) {
        marks.push({
          fingerprint: fingerprintMatch[1],
          reason: replyMatch[1].trim(),
          markedBy: candidate.user?.display_name ?? candidate.user?.nickname ?? 'Bitbucket User',
        });
      }
    }
  }

  return marks;
}

export const bitbucketPrReporter = {
  getPullRequestUrl(pullRequestNumber: string, projectRoot?: string): Promise<string> {
    const repoContext = detectBitbucketRepoFromGitRemote(projectRoot);
    return Promise.resolve(
      `https://bitbucket.org/${repoContext.workspace}/${repoContext.repoSlug}/pull-requests/${pullRequestNumber}`,
    );
  },

  async postComment(
    result: AuditResult,
    token: BitbucketResolvedToken,
    pullRequestNumber: string,
    projectRoot?: string,
    config?: AuditConfig,
  ): Promise<void> {
    const markdownReport = reportGenerator.generateMarkdown(result, config);
    const repoContext = detectBitbucketRepoFromGitRemote(projectRoot);
    const prId = Number(pullRequestNumber);

    const commentBody = `<details>\n<summary><b>🤖 Tech Audit Report: ${result.projectName}</b></summary>\n\n${markdownReport}\n</details>`;

    await createBitbucketComment(
      repoContext.workspace,
      repoContext.repoSlug,
      prId,
      token,
      commentBody,
    );
  },

  async createInlinePoster(
    token: BitbucketResolvedToken,
    pullRequestNumber: string,
    projectRoot: string | undefined,
  ): Promise<InlinePoster> {
    const repoContext = detectBitbucketRepoFromGitRemote(projectRoot);
    const prId = Number(pullRequestNumber);

    let commitSha = '';
    let baseBranch: string | undefined;
    try {
      const prInfo = await fetchBitbucketPullRequestInfo(
        repoContext.workspace,
        repoContext.repoSlug,
        prId,
        token,
      );
      commitSha = prInfo.headSha;
      baseBranch = prInfo.baseBranch;
    } catch {
      // No CLI fallback for Bitbucket (unlike glab/az) — fall back to local HEAD only.
      if (projectRoot) {
        try {
          const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], {
            cwd: projectRoot,
          });
          commitSha = stdout.trim();
        } catch {
          commitSha = 'HEAD';
        }
      }
    }

    // Comments must fetch successfully: swallowing a transient error or missing read
    // permission here would make dedup see no existing markers and repost every issue
    // on the next run, so a failure here aborts the whole posting operation instead
    // (callers already wrap createInlinePoster in a try/catch).
    const [diffLines, existingComments] = await Promise.all([
      getDiffLines(projectRoot, repoContext, prId, token, baseBranch, commitSha),
      fetchBitbucketPrComments(repoContext.workspace, repoContext.repoSlug, prId, token),
    ]);

    const existingMarkers = extractExistingMarkers(existingComments);

    function getPlacement(issue: AuditIssue): CommentPlacement {
      if (issue.filePath === undefined || !diffLines.has(issue.filePath)) return 'summary';
      const fileLines = diffLines.get(issue.filePath);
      const isOnDiffLine = issue.line !== undefined && fileLines?.has(issue.line);
      return isOnDiffLine ? 'inline' : 'file';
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
              commitSha,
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
              commitSha,
              fixes?.get(issue),
              fingerprints?.get(issue),
            ),
          })),
          ...summaryIssues.map((issue) => ({
            placement: 'summary' as const,
            target: issue.filePath ?? 'PR summary comment',
            body: formatOutsideDiffCommentBody(
              issue,
              repoContext,
              commitSha,
              fixes?.get(issue),
              fingerprints?.get(issue),
            ),
          })),
        ];

        return { comments, skippedAlreadyPosted };
      },

      async postBatch(
        issues: ReadonlyArray<AuditIssue>,
        fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
        fingerprints?: ReadonlyMap<AuditIssue, string>,
      ): Promise<BatchPostResult> {
        const { inlineIssues, fileLevelIssues, summaryIssues, skippedAlreadyPosted } =
          categorizeIssues(issues);

        for (const issue of inlineIssues) {
          const body = formatInlineCommentBody(
            issue,
            repoContext,
            commitSha,
            fixes?.get(issue),
            fingerprints?.get(issue),
          );

          await createBitbucketComment(
            repoContext.workspace,
            repoContext.repoSlug,
            prId,
            token,
            body,
            {
              path: issue.filePath,
              line: issue.line,
            },
          );
        }

        // Bitbucket has no "attached to a file but unpositioned" comment concept that is
        // reliably distinct from a general comment, so file-level issues — like GitLab's
        // equivalent placement — are posted as general (unpositioned) PR comments.
        for (const issue of fileLevelIssues) {
          if (issue.filePath === undefined) continue;
          const body = formatInlineCommentBody(
            issue,
            repoContext,
            commitSha,
            fixes?.get(issue),
            fingerprints?.get(issue),
          );

          await createBitbucketComment(
            repoContext.workspace,
            repoContext.repoSlug,
            prId,
            token,
            body,
          );
        }

        for (const issue of summaryIssues) {
          const body = formatOutsideDiffCommentBody(
            issue,
            repoContext,
            commitSha,
            fixes?.get(issue),
            fingerprints?.get(issue),
          );
          await createBitbucketComment(
            repoContext.workspace,
            repoContext.repoSlug,
            prId,
            token,
            body,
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
    token: BitbucketResolvedToken,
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

export async function collectFalsePositiveMarks(
  workspace: string,
  repoSlug: string,
  pullRequestNumber: string,
  token: BitbucketResolvedToken,
): Promise<ReadonlyArray<FalsePositiveMark>> {
  try {
    const comments = await fetchBitbucketPrComments(
      workspace,
      repoSlug,
      Number(pullRequestNumber),
      token,
    );
    return findFalsePositiveMarksFromComments(comments);
  } catch {
    return [];
  }
}
