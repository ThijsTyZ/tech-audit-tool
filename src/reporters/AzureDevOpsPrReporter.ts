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
  createAzurePrThread,
  detectAzureRepoFromGitRemote,
  fetchAzurePrBranchesWithAzCli,
  fetchAzurePrChangedFiles,
  fetchAzurePrThreads,
  fetchAzurePullRequestInfo,
  type AzureRepoContext,
  type AzureThreadResponse,
} from '../utils/azureDevopsApi';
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

function buildAzurePermalink(
  repoContext: AzureRepoContext,
  commitSha: string,
  filePath: string,
  line?: number,
): string {
  const normalizedPath = filePath.startsWith('/') ? filePath : `/${filePath}`;
  const encodedPath = encodeURIComponent(normalizedPath);
  const lineQuery = line === undefined ? '' : `&line=${String(line)}&lineEnd=${String(line)}`;
  return `${repoContext.organizationUrl}/${encodeURIComponent(repoContext.project)}/_git/${encodeURIComponent(repoContext.repo)}?path=${encodedPath}&version=GC${commitSha}${lineQuery}`;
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
  repoContext: AzureRepoContext,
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
    lines.push('', `🔗 ${buildAzurePermalink(repoContext, commitSha, issue.filePath, issue.line)}`);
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
  repoContext: AzureRepoContext,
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
      buildAzurePermalink(repoContext, commitSha, issue.filePath, issue.line),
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

// Posted one per outside-diff issue (never bundled into a single multi-issue thread):
// bundling would embed multiple `tech-audit-fp:<fingerprint>` markers in one thread's
// parent comment, and a false-positive reply has no way to say which fingerprint it
// targets, so it would always resolve to whichever marker regex matched first — silently
// misattributing the suppression. One issue per thread keeps the marker (and any reply to
// it) unambiguous.
function formatOutsideDiffCommentBody(
  issue: AuditIssue,
  repoContext: AzureRepoContext,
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
  repoContext: AzureRepoContext,
  prNumber: number,
  token: string,
  baseBranch?: string,
  headSha?: string,
): Promise<ReadonlyMap<string, ReadonlySet<number>>> {
  // First try local git diff if projectRoot is present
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

  // Fallback: fetch changed files via Azure DevOps REST API
  try {
    const changedFiles = await fetchAzurePrChangedFiles(
      repoContext.organizationUrl,
      repoContext.project,
      repoContext.repo,
      prNumber,
      token,
    );
    const result = new Map<string, ReadonlySet<number>>();
    for (const file of changedFiles) {
      // Empty set means file is changed, but specific diff lines not known (places as 'file')
      result.set(file, new Set());
    }
    return result;
  } catch {
    return new Map();
  }
}

export function extractExistingMarkers(
  threads: ReadonlyArray<AzureThreadResponse>,
): ReadonlySet<string> {
  const markers = new Set<string>();
  for (const thread of threads) {
    if (!thread.comments) continue;
    for (const comment of thread.comments) {
      if (!comment.content) continue;
      for (const match of comment.content.matchAll(issueMarkerPattern)) {
        markers.add(match[0]);
      }
    }
  }
  return markers;
}

export function findFalsePositiveMarksFromThreads(
  threads: ReadonlyArray<AzureThreadResponse>,
): ReadonlyArray<FalsePositiveMark> {
  const marks: Array<FalsePositiveMark> = [];

  for (const thread of threads) {
    if (!thread.comments || thread.comments.length < 2) continue;

    const parentComment = thread.comments.find(
      (comment) => comment.parentCommentId === 0 || comment.parentCommentId === undefined,
    );
    if (!parentComment?.content) continue;

    const fingerprintMatch = falsePositiveMarkerPattern.exec(parentComment.content);
    if (!fingerprintMatch?.[1]) continue;

    for (const comment of thread.comments) {
      if (comment.id === parentComment.id || !comment.content) continue;

      const replyMatch = falsePositiveReplyPattern.exec(comment.content);
      if (replyMatch?.[1]) {
        marks.push({
          fingerprint: fingerprintMatch[1],
          reason: replyMatch[1].trim(),
          markedBy:
            comment.author?.displayName ?? comment.author?.uniqueName ?? 'Azure DevOps User',
        });
      }
    }
  }

  return marks;
}

export const azureDevOpsPrReporter = {
  getPullRequestUrl(pullRequestNumber: string, projectRoot?: string): Promise<string> {
    const repoContext = detectAzureRepoFromGitRemote(projectRoot);
    const encodedProject = encodeURIComponent(repoContext.project);
    const encodedRepo = encodeURIComponent(repoContext.repo);
    return Promise.resolve(
      `${repoContext.organizationUrl}/${encodedProject}/_git/${encodedRepo}/pullrequest/${pullRequestNumber}`,
    );
  },

  async postComment(
    result: AuditResult,
    token: string,
    pullRequestNumber: string,
    projectRoot?: string,
    config?: AuditConfig,
  ): Promise<void> {
    const markdownReport = reportGenerator.generateMarkdown(result, config);
    const repoContext = detectAzureRepoFromGitRemote(projectRoot);
    const prNumber = Number(pullRequestNumber);

    const commentBody = `<details>\n<summary><b>🤖 Tech Audit Report: ${result.projectName}</b></summary>\n\n${markdownReport}\n</details>`;

    await createAzurePrThread(
      repoContext.organizationUrl,
      repoContext.project,
      repoContext.repo,
      prNumber,
      token,
      {
        comments: [{ content: commentBody, commentType: 1 }],
        status: 1,
      },
    );
  },

  async createInlinePoster(
    token: string,
    pullRequestNumber: string,
    projectRoot: string | undefined,
  ): Promise<InlinePoster> {
    const repoContext = detectAzureRepoFromGitRemote(projectRoot);
    const prNumber = Number(pullRequestNumber);

    let commitSha = '';
    let baseBranch: string | undefined;
    try {
      const prInfo = await fetchAzurePullRequestInfo(
        repoContext.organizationUrl,
        repoContext.project,
        repoContext.repo,
        prNumber,
        token,
      );
      commitSha = prInfo.headSha;
      baseBranch = prInfo.baseBranch;
    } catch {
      // Fallback: try az CLI if local
      if (projectRoot) {
        const branches = fetchAzurePrBranchesWithAzCli(
          prNumber,
          repoContext.organizationUrl,
          projectRoot,
        );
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

    const [diffLines, existingThreads] = await Promise.all([
      getDiffLines(projectRoot, repoContext, prNumber, token, baseBranch, commitSha),
      fetchAzurePrThreads(
        repoContext.organizationUrl,
        repoContext.project,
        repoContext.repo,
        prNumber,
        token,
      ).catch(() => [] as ReadonlyArray<AzureThreadResponse>),
    ]);

    const existingMarkers = extractExistingMarkers(existingThreads);

    function getPlacement(issue: AuditIssue): CommentPlacement {
      if (issue.filePath === undefined || !diffLines.has(issue.filePath)) return 'summary';
      const fileLines = diffLines.get(issue.filePath);
      if (issue.line !== undefined && fileLines?.has(issue.line)) {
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
            target: issue.filePath ?? 'PR summary thread',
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
          const normalizedPath = issue.filePath.startsWith('/')
            ? issue.filePath
            : `/${issue.filePath}`;
          const body = formatInlineCommentBody(
            issue,
            repoContext,
            commitSha,
            fixes?.get(issue),
            fingerprints?.get(issue),
          );

          await createAzurePrThread(
            repoContext.organizationUrl,
            repoContext.project,
            repoContext.repo,
            prNumber,
            token,
            {
              comments: [{ content: body, commentType: 1 }],
              status: 1,
              threadContext: {
                filePath: normalizedPath,
                rightFileStart: { line: issue.line, offset: 1 },
                rightFileEnd: { line: issue.line, offset: 1 },
              },
            },
          );
        }

        for (const issue of fileLevelIssues) {
          if (issue.filePath === undefined) continue;
          const normalizedPath = issue.filePath.startsWith('/')
            ? issue.filePath
            : `/${issue.filePath}`;
          const body = formatInlineCommentBody(
            issue,
            repoContext,
            commitSha,
            fixes?.get(issue),
            fingerprints?.get(issue),
          );

          await createAzurePrThread(
            repoContext.organizationUrl,
            repoContext.project,
            repoContext.repo,
            prNumber,
            token,
            {
              comments: [{ content: body, commentType: 1 }],
              status: 1,
              threadContext: {
                filePath: normalizedPath,
              },
            },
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
          await createAzurePrThread(
            repoContext.organizationUrl,
            repoContext.project,
            repoContext.repo,
            prNumber,
            token,
            {
              comments: [{ content: body, commentType: 1 }],
              status: 1,
            },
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

export async function collectFalsePositiveMarks(
  organizationUrl: string,
  project: string,
  repo: string,
  pullRequestNumber: string,
  token: string,
): Promise<ReadonlyArray<FalsePositiveMark>> {
  try {
    const threads = await fetchAzurePrThreads(
      organizationUrl,
      project,
      repo,
      Number(pullRequestNumber),
      token,
    );
    return findFalsePositiveMarksFromThreads(threads);
  } catch {
    return [];
  }
}
