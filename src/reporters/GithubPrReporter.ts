import { exec } from 'node:child_process';
import { promisify } from 'node:util';

import { reportGenerator } from '../core/ReportGenerator';
import { type AuditResult } from '../types';

const execAsync = promisify(exec);

export class GithubPrReporter {
  public constructor(
    private readonly token: string,
    private readonly prNumber: string,
  ) {}

  public async postComment(result: AuditResult): Promise<void> {
    const md = reportGenerator.generateMarkdown(result);

    // Try to get the repo URL from git; undefined if the command fails
    let repoUrl: string | undefined;
    try {
      const { stdout } = await execAsync('git config --get remote.origin.url');
      repoUrl = stdout.trim();
    } catch {
      // Git command failed; will fall back to GITHUB_REPOSITORY
    }

    let owner = '';
    let repo = '';

    // Extract owner/repo from git remote URL when available
    if (repoUrl) {
      const regex = /github\.com[/:]([a-zA-Z0-9_-]+)\/([a-zA-Z0-9_-]+?)(\.git)?$/;
      const match = regex.exec(repoUrl);
      if (match?.[1] && match[2]) {
        owner = match[1];
        repo = match[2];
      }
    }

    // Fall back to GITHUB_REPOSITORY environment variable if owner/repo not yet resolved
    if (!owner || !repo) {
      if (!process.env['GITHUB_REPOSITORY']) {
        throw new Error('Could not determine git remote url and GITHUB_REPOSITORY is not set.');
      }
      const parts = process.env['GITHUB_REPOSITORY'].split('/');
      if (parts.length === 2 && parts[0] && parts[1]) {
        owner = parts[0];
        repo = parts[1];
      }
    }

    if (!owner || !repo) {
      throw new Error(`Could not parse GitHub repo from URL: ${repoUrl ?? ''}`);
    }

    await this.sendRequest(owner, repo, md, result.projectName);
  }

  private async sendRequest(
    owner: string,
    repo: string,
    markdown: string,
    projectName = 'Root',
  ): Promise<void> {
    const apiUrl = `https://api.github.com/repos/${owner}/${repo}/issues/${this.prNumber}/comments`;

    const commentBody = `<details>\n<summary><b>🤖 Tech Audit Report: ${projectName}</b></summary>\n\n${markdown}\n</details>`;

    const response = await fetch(apiUrl, {
      method: 'POST',
      headers: {
        Accept: 'application/vnd.github.v3+json',
        Authorization: `token ${this.token}`,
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
}
