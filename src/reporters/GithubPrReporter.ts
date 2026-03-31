import { exec } from 'node:child_process';
import { promisify } from 'node:util';

import { reportGenerator } from '../core/ReportGenerator';
import { type AuditResult } from '../types';

const execAsync = promisify(exec);

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#x27;');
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

export const githubPrReporter = {
  async postComment(
    result: AuditResult,
    token: string,
    pullRequestNumber: string,
    projectRoot?: string,
  ): Promise<void> {
    const markdownReport = reportGenerator.generateMarkdown(result);

    let owner = '';
    let repo = '';

    // Try to extract owner/repo from the git remote URL
    try {
      const { stdout } = await execAsync('git config --get remote.origin.url', {
        cwd: projectRoot,
      });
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

    // Fall back to the GITHUB_REPOSITORY environment variable if git didn't provide owner/repo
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
      throw new Error(
        'Could not determine GitHub owner/repo from git remote or GITHUB_REPOSITORY.',
      );
    }

    await sendRequest(owner, repo, markdownReport, token, pullRequestNumber, result.projectName);
  },
};
