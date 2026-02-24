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

    let owner = '';
    let repo = '';

    // Try to extract owner/repo from git remote URL
    try {
      const { stdout } = await execAsync('git config --get remote.origin.url');
      const repoUrl = stdout.trim();
      const regex = /github\.com[/:]([a-zA-Z0-9_.-]+)\/([a-zA-Z0-9_.-]+?)(\.git)?$/;
      const match = regex.exec(repoUrl);
      if (match?.[1] && match[2]) {
        owner = match[1];
        repo = match[2];
      }
    } catch {
      // Git command failed, will try GITHUB_REPOSITORY fallback below
    }

    // Fallback: parse owner/repo from the GITHUB_REPOSITORY environment variable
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
        'Could not determine GitHub owner/repo. Ensure git remote is configured or GITHUB_REPOSITORY is set.',
      );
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
