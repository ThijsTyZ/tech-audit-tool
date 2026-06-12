import { exec } from 'node:child_process';
import { promisify } from 'node:util';

import { reportGenerator } from '../core/ReportGenerator';
import { type AuditIssue, type AuditResult, type FixSuggestion, type Severity } from '../types';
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
    if (line.startsWith('-')) continue;
    currentLine++;
    // Both context lines (+) and added lines are valid comment targets
    validLines.add(currentLine);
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
): string {
  const emoji = severityEmoji[issue.severity];
  const location = formatLocation(issue);
  const header =
    location === undefined
      ? `${emoji} **[${issue.severity.toUpperCase()}]** ${issue.message}`
      : `${emoji} **[${issue.severity.toUpperCase()}]** ${issue.message} — \`${location}\``;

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

  lines.push('', '*Posted by tech-audit-tool 🤖*');
  return lines.join('\n');
}

function formatSummaryIssueBody(
  issue: AuditIssue,
  repoContext: RepoContext,
  fix?: FixSuggestion,
): string {
  const emoji = severityEmoji[issue.severity];
  const lines: Array<string> = [`### ${emoji} [${issue.severity.toUpperCase()}] ${issue.message}`];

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

  return lines.join('\n');
}

function formatSummaryBody(
  issues: ReadonlyArray<AuditIssue>,
  repoContext: RepoContext,
  fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
): string {
  const sections = issues
    .map((issue) => formatSummaryIssueBody(issue, repoContext, fixes?.get(issue)))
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

async function sendSingleInlineComment(
  owner: string,
  repo: string,
  pullRequestNumber: string,
  token: string,
  commitSha: string,
  comment: GitHubReviewComment,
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
    body: JSON.stringify({
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub API field name
      commit_id: commitSha,
      path: comment.path,
      line: comment.line,
      body: comment.body,
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Failed to post inline comment: ${response.status} ${response.statusText} - ${errorText}`,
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

export interface InlinePoster {
  readonly isInDiff: (issue: AuditIssue) => boolean;
  readonly postNow: (issue: AuditIssue, fix?: FixSuggestion) => Promise<void>;
  readonly postFallbackSummary: (
    issues: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
  ) => Promise<void>;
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
  ): Promise<void> {
    const markdownReport = reportGenerator.generateMarkdown(result);
    const { owner, repo } = await detectOwnerAndRepo(projectRoot);
    await sendRequest(owner, repo, markdownReport, token, pullRequestNumber, result.projectName);
  },

  async createInlinePoster(
    token: string,
    pullRequestNumber: string,
    projectRoot: string | undefined,
  ): Promise<InlinePoster> {
    const { owner, repo } = await detectOwnerAndRepo(projectRoot);
    const [diffLines, commitSha] = await Promise.all([
      fetchPrDiffLines(owner, repo, pullRequestNumber, token),
      fetchHeadCommitSha(owner, repo, pullRequestNumber, token),
    ]);
    const repoContext: RepoContext = { owner, repo, commitSha };

    return {
      isInDiff(issue: AuditIssue): boolean {
        if (!isInlineableIssue(issue)) return false;
        return diffLines.get(issue.filePath)?.has(issue.line) === true;
      },

      async postNow(issue: AuditIssue, fix?: FixSuggestion): Promise<void> {
        if (!isInlineableIssue(issue)) return;
        await sendSingleInlineComment(owner, repo, pullRequestNumber, token, commitSha, {
          path: issue.filePath,
          line: issue.line,
          body: formatInlineCommentBody(issue, repoContext, fix),
        });
      },

      async postFallbackSummary(
        issues: ReadonlyArray<AuditIssue>,
        fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
      ): Promise<void> {
        if (issues.length === 0) return;
        const body = formatSummaryBody(issues, repoContext, fixes);
        await sendRequest(owner, repo, body, token, pullRequestNumber);
      },
    };
  },

  async postInlineComments(
    result: AuditResult,
    token: string,
    pullRequestNumber: string,
    projectRoot: string | undefined,
    issuesToPost: ReadonlyArray<AuditIssue>,
    fixes?: ReadonlyMap<AuditIssue, FixSuggestion>,
  ): Promise<void> {
    if (issuesToPost.length === 0) return;

    const { owner, repo } = await detectOwnerAndRepo(projectRoot);

    // Fetch which file+line combinations are actually in the PR diff
    const [diffLines, commitSha] = await Promise.all([
      fetchPrDiffLines(owner, repo, pullRequestNumber, token),
      fetchHeadCommitSha(owner, repo, pullRequestNumber, token),
    ]);
    const repoContext: RepoContext = { owner, repo, commitSha };

    const hasFilePath = issuesToPost.filter((issue): issue is InlineableIssue =>
      isInlineableIssue(issue),
    );
    const noFilePath = issuesToPost.filter((issue) => !isInlineableIssue(issue));

    // Only issues whose exact line appears in the PR diff can be inline comments
    const inDiff = hasFilePath.filter(
      (issue) => diffLines.get(issue.filePath)?.has(issue.line) === true,
    );
    const notInDiff = hasFilePath.filter(
      (issue) => diffLines.get(issue.filePath)?.has(issue.line) !== true,
    );

    const cannotInline = [...noFilePath, ...notInDiff];

    if (inDiff.length === 0) {
      // Nothing lands in the diff — fall back to a regular summary comment
      const markdownReport = reportGenerator.generateMarkdown(result);
      await sendRequest(owner, repo, markdownReport, token, pullRequestNumber, result.projectName);
      return;
    }

    const comments: ReadonlyArray<GitHubReviewComment> = inDiff.map((issue) => ({
      path: issue.filePath,
      line: issue.line,
      body: formatInlineCommentBody(issue, repoContext, fixes?.get(issue)),
    }));

    let fallbackBody: string | undefined;
    if (cannotInline.length > 0) {
      fallbackBody = formatSummaryBody(cannotInline, repoContext, fixes);
    }

    await sendInlineReview(
      owner,
      repo,
      pullRequestNumber,
      token,
      commitSha,
      comments,
      fallbackBody,
    );
  },
};
