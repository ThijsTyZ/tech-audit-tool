import { execFileSync } from 'node:child_process';

export interface PullRequestInfo {
  readonly number: number;
  readonly title: string;
  readonly description?: string;
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly headSha: string;
  readonly owner: string;
  readonly repo: string;
  readonly cloneUrl: string;
  readonly isFromFork: boolean;
  readonly forkCloneUrl?: string;
}

interface GitHubPullResponse {
  readonly number: number;
  readonly title: string;
  readonly body: string | null;
  readonly base: {
    readonly ref: string;
    readonly repo: {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub API field
      readonly clone_url: string;
    };
  };
  readonly head: {
    readonly ref: string;
    readonly sha: string;
    readonly repo: {
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub API field
      readonly clone_url: string;
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub API field
      readonly full_name: string;
    } | null;
  };
}

// eslint-disable-next-line @typescript-eslint/naming-convention -- Regex constant
const githubPrUrlRegex =
  /^https?:\/\/github\.com\/([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+)\/pull\/(\d+)/;

// eslint-disable-next-line @typescript-eslint/naming-convention -- Regex constant
const gitRemoteRegex = /github\.com[/:]([a-zA-Z0-9._-]+)\/([a-zA-Z0-9._-]+?)(?:\.git)?$/;

export function parseGithubPrUrl(input: string): {
  readonly owner: string;
  readonly repo: string;
  readonly prNumber: number;
} {
  const match = githubPrUrlRegex.exec(input);
  if (!match?.[1] || !match[2] || !match[3]) {
    throw new Error(
      `Invalid GitHub PR URL: ${input}. Expected format: https://github.com/owner/repo/pull/123`,
    );
  }
  return {
    owner: match[1],
    repo: match[2],
    prNumber: Number(match[3]),
  };
}

export async function fetchPullRequestInfo(
  owner: string,
  repo: string,
  prNumber: number,
  token: string,
): Promise<PullRequestInfo> {
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/pulls/${String(prNumber)}`;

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
      `GitHub API error: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }

  const data = (await response.json()) as GitHubPullResponse;

  const baseFullName = `${owner}/${repo}`;
  const headFullName = data.head.repo?.full_name ?? baseFullName;
  const isFromFork = headFullName !== baseFullName;

  const result: PullRequestInfo = {
    number: data.number,
    title: data.title,
    ...(data.body ? { description: data.body } : {}),
    baseBranch: data.base.ref,
    headBranch: data.head.ref,
    headSha: data.head.sha,
    owner,
    repo,
    cloneUrl: data.base.repo.clone_url,
    isFromFork,
  };

  if (isFromFork && data.head.repo?.clone_url) {
    return { ...result, forkCloneUrl: data.head.repo.clone_url };
  }

  return result;
}

/**
 * Detects owner/repo from the git remote at `cwd`, falling back to the
 * GITHUB_REPOSITORY env var (set automatically on GitHub Actions runners) when
 * the git remote can't be resolved — e.g. non-default checkouts, submodule-only
 * checkouts, or self-hosted runners with stripped remotes.
 */
export function detectRepoFromGitRemote(cwd: string): {
  readonly owner: string;
  readonly repo: string;
} {
  let remoteUrl: string | undefined;
  try {
    // eslint-disable-next-line sonarjs/no-os-command-from-path
    remoteUrl = execFileSync('git', ['config', '--get', 'remote.origin.url'], {
      cwd,
      encoding: 'utf8',
    }).trim();
  } catch {
    remoteUrl = undefined;
  }

  const match = remoteUrl === undefined ? null : gitRemoteRegex.exec(remoteUrl);
  if (match?.[1] && match[2]) {
    return { owner: match[1], repo: match[2] };
  }

  const githubRepository = process.env['GITHUB_REPOSITORY'];
  if (githubRepository) {
    const parts = githubRepository.split('/');
    if (parts.length === 2 && parts[0] && parts[1]) {
      return { owner: parts[0], repo: parts[1] };
    }
  }

  if (remoteUrl === undefined) {
    throw new Error(
      'Could not detect GitHub repository from git remote. ' +
        'Make sure you are in a git repository with a GitHub remote, ' +
        'or use --repo owner/repo or --pr-url instead.',
    );
  }

  throw new Error(
    `Git remote origin does not point to GitHub: ${remoteUrl}. ` +
      'Use --repo owner/repo or --pr-url instead.',
  );
}

/**
 * The Authorization header for git over HTTPS against GitHub. GitHub's git endpoint does not
 * accept `Bearer` (git then asks for a username and the clone fails); it takes Basic auth with
 * `x-access-token` as the user, like actions/checkout. Works for GITHUB_TOKEN, app tokens and
 * personal access tokens.
 */
export function buildGithubGitAuthHeader(token: string): string {
  const base64Auth = Buffer.from(`x-access-token:${token.trim()}`).toString('base64');
  return `Basic ${base64Auth}`;
}

/**
 * Resolves a GitHub token in order of preference:
 * explicit flag value → GITHUB_TOKEN env var → `gh auth token` (gh CLI).
 * Returns undefined when no token can be found.
 */
export function resolveGithubToken(explicitToken?: string): string | undefined {
  if (explicitToken) return explicitToken;

  const environmentToken = process.env['GITHUB_TOKEN'];
  if (environmentToken) return environmentToken;

  try {
    // eslint-disable-next-line sonarjs/no-os-command-from-path
    const ghToken = execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
    if (ghToken) {
      console.log('Using GitHub token from gh CLI.');
      return ghToken;
    }
  } catch {
    // gh CLI not installed or not authenticated
  }

  return undefined;
}

interface GhPrViewResponse {
  readonly baseRefName: string;
  readonly headRefName: string;
  readonly title?: string;
  readonly body?: string;
}

export interface GhPrBranches {
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly title?: string;
  readonly description?: string;
}

export type CommitStatusState = 'error' | 'failure' | 'pending' | 'success';

export interface CommitStatusOptions {
  readonly owner: string;
  readonly repo: string;
  readonly sha: string;
  readonly token: string;
  readonly state: CommitStatusState;
  readonly description: string;
  readonly context?: string;
  readonly targetUrl?: string;
}

/**
 * Sets a commit status on a given SHA via the GitHub Commit Status API, so the
 * audit result can be surfaced as a real status check (usable as a required
 * check in branch protection), not just the process exit code.
 */
export async function createCommitStatus(options: CommitStatusOptions): Promise<void> {
  const { owner, repo, sha, token, state, description, context, targetUrl } = options;
  const apiUrl = `https://api.github.com/repos/${owner}/${repo}/statuses/${sha}`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/vnd.github.v3+json',
      Authorization: `token ${token}`,
      'Content-Type': 'application/json',
      'User-Agent': 'tech-audit-tool',
    },
    body: JSON.stringify({
      state,
      description,
      context: context ?? 'tech-audit',
      // eslint-disable-next-line @typescript-eslint/naming-convention -- GitHub API field
      ...(targetUrl ? { target_url: targetUrl } : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `GitHub API error setting commit status: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }
}

/**
 * Fetch PR base/head branch names (plus title and description) using the `gh` CLI.
 * Returns undefined if `gh` is not available or the command fails.
 */
export function fetchPrBranchesWithGhCli(
  prNumber: number,
  owner: string,
  repo: string,
  cwd: string,
): GhPrBranches | undefined {
  try {
    const stdout = execFileSync(
      // eslint-disable-next-line sonarjs/no-os-command-from-path
      'gh',
      [
        'pr',
        'view',
        String(prNumber),
        '--repo',
        `${owner}/${repo}`,
        '--json',
        'baseRefName,headRefName,title,body',
      ],
      { cwd, encoding: 'utf8' },
    );
    const data = JSON.parse(stdout) as GhPrViewResponse;
    if (!data.baseRefName || !data.headRefName) {
      return undefined;
    }
    return {
      baseBranch: data.baseRefName,
      headBranch: data.headRefName,
      ...(data.title ? { title: data.title } : {}),
      ...(data.body ? { description: data.body } : {}),
    };
  } catch {
    return undefined;
  }
}
