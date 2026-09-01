import { execFileSync } from 'node:child_process';

export interface GitlabMrInfo {
  readonly host: string;
  readonly projectPath: string;
  readonly mrIid: number;
}

export interface GitlabRepoContext {
  readonly host: string;
  readonly projectPath: string;
}

export interface GitlabMrBranches {
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly title?: string;
  readonly description?: string;
}

export interface GitlabMergeRequestInfo {
  readonly iid: number;
  readonly title: string;
  readonly description?: string;
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly headSha: string;
  readonly host: string;
  readonly projectPath: string;
  readonly webUrl: string;
  readonly cloneUrl: string;
  readonly isFromFork: boolean;
  readonly forkCloneUrl?: string;
}

export type GitlabCommitStatusState = 'pending' | 'running' | 'success' | 'failed' | 'canceled';

export interface GitlabCommitStatusOptions {
  readonly host: string;
  readonly projectPath: string;
  readonly sha: string;
  readonly token: GitlabResolvedToken;
  readonly state: GitlabCommitStatusState;
  readonly description: string;
  readonly contextName?: string;
  readonly targetUrl?: string;
}

export interface GitlabResolvedToken {
  readonly token: string;
  readonly headerName: 'PRIVATE-TOKEN' | 'JOB-TOKEN';
}

/* eslint-disable @typescript-eslint/naming-convention -- GitLab API field names (snake_case) */
export interface GitlabNote {
  readonly id: number;
  readonly body?: string;
  readonly author?: {
    readonly name?: string;
    readonly username?: string;
  };
  readonly system?: boolean;
}

export interface GitlabDiscussion {
  readonly id: string;
  readonly notes?: ReadonlyArray<GitlabNote>;
}

export interface GitlabDiscussionPosition {
  readonly base_sha: string;
  readonly start_sha: string;
  readonly head_sha: string;
  readonly position_type: 'text';
  readonly new_path?: string;
  readonly new_line?: number;
  readonly old_path?: string;
  readonly old_line?: number;
}

interface GitlabApiMergeRequestResponse {
  readonly iid: number;
  readonly title: string;
  readonly description?: string;
  readonly source_branch: string;
  readonly target_branch: string;
  readonly web_url: string;
  readonly source_project_id: number;
  readonly target_project_id: number;
  readonly diff_refs?: {
    readonly base_sha?: string;
    readonly start_sha?: string;
    readonly head_sha?: string;
  };
  readonly sha?: string;
}

interface GitlabApiChange {
  readonly old_path?: string;
  readonly new_path?: string;
  readonly diff?: string;
  readonly deleted_file?: boolean;
}

interface GitlabApiChangesResponse {
  readonly changes?: ReadonlyArray<GitlabApiChange>;
  readonly diff_refs?: {
    readonly base_sha?: string;
    readonly start_sha?: string;
    readonly head_sha?: string;
  };
}

interface GitlabMrShowResponse {
  readonly source_branch?: string;
  readonly target_branch?: string;
  readonly title?: string;
  readonly description?: string;
}

interface GitlabApiProjectResponse {
  readonly http_url_to_repo?: string;
}
/* eslint-enable @typescript-eslint/naming-convention */

const gitlabMrUrlRegex = /^(https?):\/\/([^/]+)\/(.+)\/-\/merge_requests\/(\d+)/;

const gitlabHttpsRemoteRegex = /^(https?):\/\/(?:[^@/]+@)?([^/]+)\/(.+?)(?:\.git)?\/?$/;

const gitlabSshUrlRemoteRegex = /^ssh:\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/;

const gitlabScpRemoteRegex = /^(?:[^@/]+@)?([^/:]+):(.+?)(?:\.git)?\/?$/;

function tryDecodeUriComponent(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/**
 * Normalizes a GitLab host or full URL into `https://<host>` with no trailing slash.
 */
export function normalizeGitlabHost(rawHostOrUrl: string): string {
  let trimmed = rawHostOrUrl.trim();
  while (trimmed.endsWith('/')) {
    trimmed = trimmed.slice(0, -1);
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  return `https://${trimmed}`;
}

/**
 * Extract host and project path (namespace/subgroup/project) from a GitLab git remote URL.
 * Works for both gitlab.com and self-managed instances since GitLab has no fixed domain;
 * callers should only invoke this once they already know the remote points at GitLab.
 */
export function parseGitlabRepoContextFromRemote(remoteUrl: string): GitlabRepoContext | undefined {
  const httpsMatch = gitlabHttpsRemoteRegex.exec(remoteUrl);
  if (httpsMatch) {
    const [, scheme, host, projectPath] = httpsMatch;
    if (scheme && host && projectPath) {
      return {
        host: `${scheme}://${tryDecodeUriComponent(host) ?? host}`,
        projectPath: tryDecodeUriComponent(projectPath) ?? projectPath,
      };
    }
  }

  // SSH remotes carry no scheme for the web/API host, which is served over HTTPS on
  // gitlab.com and virtually every self-managed instance — unlike the HTTPS remote
  // case above, there is no signal in the URL to preserve here.
  const sshUrlMatch = gitlabSshUrlRemoteRegex.exec(remoteUrl);
  if (sshUrlMatch) {
    const [, host, projectPath] = sshUrlMatch;
    if (host && projectPath) {
      return {
        host: `https://${tryDecodeUriComponent(host) ?? host}`,
        projectPath: tryDecodeUriComponent(projectPath) ?? projectPath,
      };
    }
  }

  const scpMatch = gitlabScpRemoteRegex.exec(remoteUrl);
  if (scpMatch) {
    const [, host, projectPath] = scpMatch;
    if (host && projectPath) {
      return {
        host: `https://${tryDecodeUriComponent(host) ?? host}`,
        projectPath: tryDecodeUriComponent(projectPath) ?? projectPath,
      };
    }
  }

  return undefined;
}

/**
 * Detects the GitLab host and project path from the git remote at `cwd`, falling back to
 * GitLab CI predefined environment variables when the git remote can't be resolved.
 */
export function detectGitlabRepoFromGitRemote(cwd?: string): GitlabRepoContext {
  if (cwd) {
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

    if (remoteUrl) {
      const parsed = parseGitlabRepoContextFromRemote(remoteUrl);
      if (parsed) {
        return parsed;
      }
    }
  }

  const serverUrl = process.env['CI_SERVER_URL'];
  const projectPath = process.env['CI_PROJECT_PATH'];

  if (serverUrl && projectPath) {
    return {
      host: normalizeGitlabHost(serverUrl),
      projectPath,
    };
  }

  throw new Error(
    'Could not detect GitLab repository from git remote or environment variables. ' +
      'Make sure you are in a git repository with a GitLab remote, ' +
      'or pass a valid GitLab MR URL.',
  );
}

/**
 * Resolves a GitLab token in order of preference: explicit flag value → GITLAB_TOKEN →
 * CI_JOB_TOKEN (GitLab CI). Returns the token together with the header it must be sent
 * under — personal/project access tokens use `PRIVATE-TOKEN`, the CI job token uses
 * `JOB-TOKEN`.
 */
export function resolveGitlabToken(explicitToken?: string): GitlabResolvedToken | undefined {
  if (explicitToken) return { token: explicitToken, headerName: 'PRIVATE-TOKEN' };

  const environmentToken = process.env['GITLAB_TOKEN'];
  if (environmentToken) return { token: environmentToken, headerName: 'PRIVATE-TOKEN' };

  const jobToken = process.env['CI_JOB_TOKEN'];
  if (jobToken) return { token: jobToken, headerName: 'JOB-TOKEN' };

  return undefined;
}

/**
 * Build the `Authorization` header value used to authenticate `git clone`/`git fetch`
 * over HTTPS with a GitLab token, using GitLab's documented Basic auth username for
 * each token kind: `oauth2` for personal/project access tokens (`PRIVATE-TOKEN`), and
 * `gitlab-ci-token` for the CI job token (`JOB-TOKEN`) — GitLab rejects `oauth2` as the
 * username for `CI_JOB_TOKEN`-based git authentication.
 */
export function buildGitlabGitAuthHeader(token: GitlabResolvedToken): string {
  const username = token.headerName === 'JOB-TOKEN' ? 'gitlab-ci-token' : 'oauth2';
  const base64Auth = Buffer.from(`${username}:${token.token.trim()}`).toString('base64');
  return `Basic ${base64Auth}`;
}

function buildGitlabHeaders(token: GitlabResolvedToken): Record<string, string> {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'tech-audit-tool',
    [token.headerName]: token.token,
  };
}

/**
 * Parse a GitLab merge request URL into its components.
 * Expected format: `https://<host>/<namespace>/<project>/-/merge_requests/<iid>`,
 * where `<namespace>/<project>` may contain nested subgroups.
 */
export function parseGitlabMrUrl(input: string): GitlabMrInfo {
  const match = gitlabMrUrlRegex.exec(input);
  if (!match) {
    throw new Error(
      `Invalid GitLab MR URL: ${input}. Expected format: ` +
        'https://<host>/<namespace>/<project>/-/merge_requests/<iid>',
    );
  }

  const [, scheme, host, projectPath, mrIid] = match;
  if (!scheme || !host || !projectPath || !mrIid) {
    throw new Error(
      `Invalid GitLab MR URL: ${input}. Expected format: ` +
        'https://<host>/<namespace>/<project>/-/merge_requests/<iid>',
    );
  }

  return {
    host: `${scheme}://${host}`,
    projectPath: tryDecodeUriComponent(projectPath) ?? projectPath,
    mrIid: Number(mrIid),
  };
}

function projectApiBase(host: string, projectPath: string): string {
  return `${host}/api/v4/projects/${encodeURIComponent(projectPath)}`;
}

/**
 * Fetch MR metadata (title, branches, sha, web URL, fork status) via the GitLab REST API.
 */
export async function fetchGitlabMergeRequestInfo(
  host: string,
  projectPath: string,
  mrIid: number,
  token: GitlabResolvedToken,
): Promise<GitlabMergeRequestInfo> {
  const apiUrl = `${projectApiBase(host, projectPath)}/merge_requests/${String(mrIid)}`;

  const response = await fetch(apiUrl, { headers: buildGitlabHeaders(token) });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `GitLab API error: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }

  const data = (await response.json()) as GitlabApiMergeRequestResponse;
  const headSha = data.diff_refs?.head_sha ?? data.sha ?? '';
  const isFromFork = data.source_project_id !== data.target_project_id;

  let forkCloneUrl: string | undefined;
  if (isFromFork) {
    try {
      const sourceProjectResponse = await fetch(
        `${host}/api/v4/projects/${String(data.source_project_id)}`,
        { headers: buildGitlabHeaders(token) },
      );
      if (sourceProjectResponse.ok) {
        const sourceProject = (await sourceProjectResponse.json()) as GitlabApiProjectResponse;
        forkCloneUrl = sourceProject.http_url_to_repo;
      }
    } catch {
      // Best-effort: fall back to the caller's fork-without-clone-URL error handling
    }
  }

  return {
    iid: data.iid,
    title: data.title,
    ...(data.description ? { description: data.description } : {}),
    baseBranch: data.target_branch,
    headBranch: data.source_branch,
    headSha,
    host,
    projectPath,
    webUrl: data.web_url,
    cloneUrl: `${host}/${projectPath}.git`,
    isFromFork,
    ...(forkCloneUrl ? { forkCloneUrl } : {}),
  };
}

function parseHunksToValidLines(diff: string): ReadonlySet<number> {
  const validLines = new Set<number>();
  let currentLine = 0;

  for (const line of diff.split('\n')) {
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

/**
 * Fetch the per-file diffs of an MR and the diff refs needed to anchor inline discussions.
 */
export async function fetchGitlabMrChanges(
  host: string,
  projectPath: string,
  mrIid: number,
  token: GitlabResolvedToken,
): Promise<{
  readonly diffLines: ReadonlyMap<string, ReadonlySet<number>>;
  readonly diffRefs?: {
    readonly baseSha: string;
    readonly startSha: string;
    readonly headSha: string;
  };
}> {
  const apiUrl = `${projectApiBase(host, projectPath)}/merge_requests/${String(mrIid)}/changes`;

  const response = await fetch(apiUrl, { headers: buildGitlabHeaders(token) });

  if (!response.ok) {
    return { diffLines: new Map() };
  }

  const data = (await response.json()) as GitlabApiChangesResponse;
  const diffLines = new Map<string, ReadonlySet<number>>();

  for (const change of data.changes ?? []) {
    if (!change.new_path || change.deleted_file) continue;
    diffLines.set(change.new_path, change.diff ? parseHunksToValidLines(change.diff) : new Set());
  }

  const refs = data.diff_refs;
  const diffRefs =
    refs?.base_sha && refs.start_sha && refs.head_sha
      ? { baseSha: refs.base_sha, startSha: refs.start_sha, headSha: refs.head_sha }
      : undefined;

  return { diffLines, ...(diffRefs ? { diffRefs } : {}) };
}

const discussionsPerPage = 100;
const maxDiscussionPages = 20;

/**
 * Fetch all discussions (threads of notes) on a GitLab MR, paginated.
 */
export async function fetchGitlabMrDiscussions(
  host: string,
  projectPath: string,
  mrIid: number,
  token: GitlabResolvedToken,
): Promise<ReadonlyArray<GitlabDiscussion>> {
  const discussions: Array<GitlabDiscussion> = [];

  for (let page = 1; page <= maxDiscussionPages; page++) {
    const apiUrl = `${projectApiBase(host, projectPath)}/merge_requests/${String(mrIid)}/discussions?per_page=${String(discussionsPerPage)}&page=${String(page)}`;
    const response = await fetch(apiUrl, { headers: buildGitlabHeaders(token) });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `GitLab API error fetching discussions: ${String(response.status)} ${response.statusText} - ${errorText}`,
      );
    }

    const pageData = (await response.json()) as ReadonlyArray<GitlabDiscussion>;
    discussions.push(...pageData);

    if (pageData.length < discussionsPerPage) break;
  }

  return discussions;
}

/**
 * Create a new discussion on a GitLab MR, optionally anchored to a diff position for an
 * inline comment. Omit `position` to create a general (unpositioned) MR-level discussion.
 */
export async function createGitlabMrDiscussion(
  host: string,
  projectPath: string,
  mrIid: number,
  token: GitlabResolvedToken,
  body: string,
  position?: GitlabDiscussionPosition,
): Promise<GitlabDiscussion> {
  const apiUrl = `${projectApiBase(host, projectPath)}/merge_requests/${String(mrIid)}/discussions`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: buildGitlabHeaders(token),
    body: JSON.stringify({
      body,
      ...(position ? { position } : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `GitLab API error creating discussion: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }

  return (await response.json()) as GitlabDiscussion;
}

/**
 * Post a commit status (pipeline status) for a GitLab commit SHA.
 */
export async function createGitlabCommitStatus(options: GitlabCommitStatusOptions): Promise<void> {
  const { host, projectPath, sha, token, state, description, contextName, targetUrl } = options;

  const apiUrl = `${projectApiBase(host, projectPath)}/statuses/${encodeURIComponent(sha)}`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: buildGitlabHeaders(token),
    body: JSON.stringify({
      state,
      name: contextName ?? 'tech-audit',
      description,
      ...(targetUrl ? { target_url: targetUrl } : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `GitLab API error setting commit status: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }
}

/**
 * Fetch MR base/head branch names (plus title and description) using the `glab` CLI.
 * Requires `glab` to be installed and authenticated (`glab auth login`). Returns undefined
 * if `glab` is unavailable or the command fails.
 */
export function fetchGitlabMrBranchesWithGlabCli(
  mrIid: number,
  cwd: string,
): GitlabMrBranches | undefined {
  try {
    const stdout = execFileSync(
      // eslint-disable-next-line sonarjs/no-os-command-from-path
      'glab',
      ['mr', 'view', String(mrIid), '--output', 'json'],
      { cwd, encoding: 'utf8' },
    );
    const data = JSON.parse(stdout) as GitlabMrShowResponse;
    if (!data.source_branch || !data.target_branch) {
      return undefined;
    }
    return {
      baseBranch: data.target_branch,
      headBranch: data.source_branch,
      ...(data.title ? { title: data.title } : {}),
      ...(data.description ? { description: data.description } : {}),
    };
  } catch {
    return undefined;
  }
}
