import { exec } from 'node:child_process';
import { promisify } from 'node:util';

import { reportGenerator } from '../core/ReportGenerator';
import { type AuditIssue, type AuditResult, type Severity } from '../types';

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
    if (file.patch !== undefined) {
      result.set(file.filename, parseDiffValidLines(file.patch));
    } else {
      // Binary files or files without a patch — no valid lines
      result.set(file.filename, new Set());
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

function formatInlineCommentBody(issue: AuditIssue): string {
  const emoji = severityEmoji[issue.severity];
  const lines: Array<string> = [
    `${emoji} **[${issue.severity.toUpperCase()}] Tech Audit Issue**`,
    '',
    issue.message,
  ];

  if (issue.details !== undefined) {
    lines.push('', `**Details:** ${issue.details}`);
  }
  if (issue.recommendation !== undefined) {
    lines.push('', `**Recommendation:** ${issue.recommendation}`);
  }
  if (issue.snippet !== undefined) {
    lines.push('', '```', issue.snippet, '```');
  }

  lines.push('', '*Posted by tech-audit-tool 🤖*');
  return lines.join('\n');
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
    ...(fallbackBody !== undefined ? { body: fallbackBody } : {}),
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
  readonly postNow: (issue: AuditIssue) => Promise<void>;
  readonly postFallbackSummary: (issues: ReadonlyArray<AuditIssue>) => Promise<void>;
}

export const githubPrReporter = {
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

    return {
      isInDiff(issue: AuditIssue): boolean {
        if (!isInlineableIssue(issue)) return false;
        const validLines = diffLines.get(issue.filePath);
        return validLines !== undefined && validLines.has(issue.line);
      },

      async postNow(issue: AuditIssue): Promise<void> {
        if (!isInlineableIssue(issue)) return;
        await sendSingleInlineComment(owner, repo, pullRequestNumber, token, commitSha, {
          path: issue.filePath,
          line: issue.line,
          body: formatInlineCommentBody(issue),
        });
      },

      async postFallbackSummary(issues: ReadonlyArray<AuditIssue>): Promise<void> {
        if (issues.length === 0) return;
        const issueLines = issues
          .map((issue) => {
            const location =
              issue.filePath !== undefined
                ? ` (${issue.filePath}${issue.line !== undefined ? `:${String(issue.line)}` : ''})`
                : '';
            return `- **[${issue.severity.toUpperCase()}]**${location} ${issue.message}`;
          })
          .join('\n');
        const body =
          `> ⚠️ ${String(issues.length)} issue(s) are outside the PR diff and could not be posted as inline comments:\n\n${issueLines}`;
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
  ): Promise<void> {
    if (issuesToPost.length === 0) return;

    const { owner, repo } = await detectOwnerAndRepo(projectRoot);

    // Fetch which file+line combinations are actually in the PR diff
    const diffLines = await fetchPrDiffLines(owner, repo, pullRequestNumber, token);

    const hasFilePath = issuesToPost.filter(isInlineableIssue);
    const noFilePath = issuesToPost.filter((issue) => !isInlineableIssue(issue));

    // Only issues whose exact line appears in the PR diff can be inline comments
    const inDiff = hasFilePath.filter((issue) => {
      const validLines = diffLines.get(issue.filePath);
      return validLines !== undefined && validLines.has(issue.line);
    });
    const notInDiff = hasFilePath.filter((issue) => {
      const validLines = diffLines.get(issue.filePath);
      return validLines === undefined || !validLines.has(issue.line);
    });

    const cannotInline = [...noFilePath, ...notInDiff];

    if (inDiff.length === 0) {
      // Nothing lands in the diff — fall back to a regular summary comment
      const markdownReport = reportGenerator.generateMarkdown(result);
      await sendRequest(owner, repo, markdownReport, token, pullRequestNumber, result.projectName);
      return;
    }

    const commitSha = await fetchHeadCommitSha(owner, repo, pullRequestNumber, token);

    const comments: ReadonlyArray<GitHubReviewComment> = inDiff.map((issue) => ({
      path: issue.filePath,
      line: issue.line,
      body: formatInlineCommentBody(issue),
    }));

    let fallbackBody: string | undefined;
    if (cannotInline.length > 0) {
      const issueLines = cannotInline
        .map((issue) => {
          const location =
            issue.filePath !== undefined
              ? ` (${issue.filePath}${issue.line !== undefined ? `:${String(issue.line)}` : ''})`
              : '';
          return `- **[${issue.severity.toUpperCase()}]**${location} ${issue.message}`;
        })
        .join('\n');
      fallbackBody = `> ⚠️ ${String(cannotInline.length)} issue(s) are outside the PR diff and could not be posted as inline comments:\n\n${issueLines}`;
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
