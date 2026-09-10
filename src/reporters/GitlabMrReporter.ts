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
  createGitlabMrDiscussion,
  detectGitlabRepoFromGitRemote,
  fetchGitlabMrBranchesWithGlabCli,
  fetchGitlabMrChanges,
  fetchGitlabMrDiscussions,
  fetchGitlabMergeRequestInfo,
  type GitlabDiscussion,
  type GitlabDiscussionPosition,
  type GitlabRepoContext,
  type GitlabResolvedToken,
} from '../utils/gitlabApi';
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

function buildGitlabPermalink(
  repoContext: GitlabRepoContext,
  commitSha: string,
  filePath: string,
  line?: number,
): string {
  const lineFragment = line === undefined ? '' : `#L${String(line)}`;
  return `${repoContext.host}/${repoContext.projectPath}/-/blob/${commitSha}/${filePath}${lineFragment}`;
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
  repoContext: GitlabRepoContext,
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
      `🔗 ${buildGitlabPermalink(repoContext, commitSha, issue.filePath, issue.line)}`,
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
  repoContext: GitlabRepoContext,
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
      buildGitlabPermalink(repoContext, commitSha, issue.filePath, issue.line),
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

// Posted one per outside-diff issue (never bundled into a single multi-issue discussion):
// bundling would embed multiple `tech-audit-fp:<fingerprint>` markers in one discussion
// body, and a false-positive reply has no way to say which fingerprint it targets, so it
// would always resolve to whichever marker regex matched first — silently misattributing
// the suppression. One issue per discussion keeps the marker (and any reply to it)
// unambiguous.
function formatOutsideDiffCommentBody(
  issue: AuditIssue,
  repoContext: GitlabRepoContext,
  commitSha: string,
  fix?: FixSuggestion,
  fingerprint?: string,
): string {
  const issueBody = formatSummaryIssueBody(issue, repoContext, commitSha, fix, fingerprint);
  return `> ⚠️ This issue is outside the MR diff and could not be posted as an inline comment:\n\n${issueBody}`;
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
  repoContext: GitlabRepoContext,
  mrIid: number,
  token: GitlabResolvedToken,
  baseBranch: string | undefined,
  headSha: string | undefined,
): Promise<{
  readonly diffLines: ReadonlyMap<string, ReadonlySet<number>>;
  readonly diffRefs?: {
    readonly baseSha: string;
    readonly startSha: string;
    readonly headSha: string;
  };
}> {
  const remote = await fetchGitlabMrChanges(
    repoContext.host,
    repoContext.projectPath,
    mrIid,
    token,
  );
  if (remote.diffLines.size > 0) {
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
        // execFile (no shell) — targetRef/baseBranch/sourceRef come from the MR API
        // and must never be interpolated into a shell command string.
        const { stdout } = await execFileAsync('git', commandArguments, {
          cwd: projectRoot,
          maxBuffer: gitDiffMaxBuffer,
        });
        if (stdout.trim().length > 0) {
          return { diffLines: parseDiffValidLinesFromGitDiff(stdout) };
        }
      } catch {
        // Try next diff command
      }
    }
  }

  return { diffLines: new Map() };
}

export function extractExistingMarkers(
  discussions: ReadonlyArray<GitlabDiscussion>,
): ReadonlySet<string> {
  const markers = new Set<string>();
  for (const discussion of discussions) {
    for (const note of discussion.notes ?? []) {
      if (!note.body) continue;
      for (const match of note.body.matchAll(issueMarkerPattern)) {
        markers.add(match[0]);
      }
    }
  }
  return markers;
}

export function findFalsePositiveMarksFromDiscussions(
  discussions: ReadonlyArray<GitlabDiscussion>,
): ReadonlyArray<FalsePositiveMark> {
  const marks: Array<FalsePositiveMark> = [];

  for (const discussion of discussions) {
    const notes = discussion.notes ?? [];
    if (notes.length < 2) continue;

    const [rootNote, ...replies] = notes;
    if (!rootNote?.body) continue;

    const fingerprintMatch = falsePositiveMarkerPattern.exec(rootNote.body);
    if (!fingerprintMatch?.[1]) continue;

    for (const reply of replies) {
      if (!reply.body || reply.system) continue;
      const replyMatch = falsePositiveReplyPattern.exec(reply.body);
      if (replyMatch?.[1]) {
        marks.push({
          fingerprint: fingerprintMatch[1],
          reason: replyMatch[1].trim(),
          markedBy: reply.author?.name ?? reply.author?.username ?? 'GitLab User',
        });
      }
    }
  }

  return marks;
}

export const gitlabMrReporter = {
  getPullRequestUrl(mergeRequestNumber: string, projectRoot?: string): Promise<string> {
    const repoContext = detectGitlabRepoFromGitRemote(projectRoot);
    return Promise.resolve(
      `${repoContext.host}/${repoContext.projectPath}/-/merge_requests/${mergeRequestNumber}`,
    );
  },

  async postComment(
    result: AuditResult,
    token: GitlabResolvedToken,
    mergeRequestNumber: string,
    projectRoot?: string,
    config?: AuditConfig,
  ): Promise<void> {
    const markdownReport = reportGenerator.generateMarkdown(result, config);
    const repoContext = detectGitlabRepoFromGitRemote(projectRoot);
    const mrIid = Number(mergeRequestNumber);

    const commentBody = `<details>\n<summary><b>🤖 Tech Audit Report: ${result.projectName}</b></summary>\n\n${markdownReport}\n</details>`;

    await createGitlabMrDiscussion(
      repoContext.host,
      repoContext.projectPath,
      mrIid,
      token,
      commentBody,
    );
  },

  async createInlinePoster(
    token: GitlabResolvedToken,
    mergeRequestNumber: string,
    projectRoot: string | undefined,
  ): Promise<InlinePoster> {
    const repoContext = detectGitlabRepoFromGitRemote(projectRoot);
    const mrIid = Number(mergeRequestNumber);

    let commitSha = '';
    let baseBranch: string | undefined;
    try {
      const mrInfo = await fetchGitlabMergeRequestInfo(
        repoContext.host,
        repoContext.projectPath,
        mrIid,
        token,
      );
      commitSha = mrInfo.headSha;
      baseBranch = mrInfo.baseBranch;
    } catch {
      // Fallback: try glab CLI if local
      if (projectRoot) {
        const branches = fetchGitlabMrBranchesWithGlabCli(mrIid, projectRoot);
        if (branches) {
          baseBranch = branches.baseBranch;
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
    }

    // Discussions must fetch successfully: swallowing a transient error or missing
    // read permission here would make dedup see no existing markers and repost every
    // issue on the next run, so a failure here aborts the whole posting operation
    // instead (callers already wrap createInlinePoster in a try/catch).
    const [{ diffLines, diffRefs }, existingDiscussions] = await Promise.all([
      getDiffLines(projectRoot, repoContext, mrIid, token, baseBranch, commitSha),
      fetchGitlabMrDiscussions(repoContext.host, repoContext.projectPath, mrIid, token),
    ]);

    const existingMarkers = extractExistingMarkers(existingDiscussions);

    function getPlacement(issue: AuditIssue): CommentPlacement {
      if (issue.filePath === undefined || !diffLines.has(issue.filePath)) return 'summary';
      const fileLines = diffLines.get(issue.filePath);
      const isOnDiffLine = issue.line !== undefined && fileLines?.has(issue.line);
      // Positioned (inline) discussions require diff refs; without them, fall back to a
      // general file-level comment even when the issue's line is in the diff.
      if (isOnDiffLine && diffRefs) return 'inline';
      return 'file';
    }

    function buildPosition(issue: InlineableIssue): GitlabDiscussionPosition {
      // Only called for issues placed 'inline', which getPlacement only returns when diffRefs
      // is defined.
      if (!diffRefs) {
        throw new Error('buildPosition called without diff refs');
      }
      return {
        base_sha: diffRefs.baseSha,
        start_sha: diffRefs.startSha,
        head_sha: diffRefs.headSha,
        position_type: 'text',
        new_path: issue.filePath,
        new_line: issue.line,
      };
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
            target: issue.filePath ?? 'MR summary discussion',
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

          await createGitlabMrDiscussion(
            repoContext.host,
            repoContext.projectPath,
            mrIid,
            token,
            body,
            buildPosition(issue),
          );
        }

        for (const issue of fileLevelIssues) {
          if (issue.filePath === undefined) continue;
          const body = formatInlineCommentBody(
            issue,
            repoContext,
            commitSha,
            fixes?.get(issue),
            fingerprints?.get(issue),
          );

          await createGitlabMrDiscussion(
            repoContext.host,
            repoContext.projectPath,
            mrIid,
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
          await createGitlabMrDiscussion(
            repoContext.host,
            repoContext.projectPath,
            mrIid,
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
    token: GitlabResolvedToken,
    mergeRequestNumber: string,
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

    const poster = await this.createInlinePoster(token, mergeRequestNumber, projectRoot);
    return poster.postBatch(issuesToPost, fixes, fingerprints);
  },
};

export async function collectFalsePositiveMarks(
  host: string,
  projectPath: string,
  mergeRequestNumber: string,
  token: GitlabResolvedToken,
): Promise<ReadonlyArray<FalsePositiveMark>> {
  try {
    const discussions = await fetchGitlabMrDiscussions(
      host,
      projectPath,
      Number(mergeRequestNumber),
      token,
    );
    return findFalsePositiveMarksFromDiscussions(discussions);
  } catch {
    return [];
  }
}
