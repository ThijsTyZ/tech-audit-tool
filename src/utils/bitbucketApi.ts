import { execFileSync } from 'node:child_process';

export interface BitbucketPrInfo {
  readonly workspace: string;
  readonly repoSlug: string;
  readonly prId: number;
}

export interface BitbucketRepoContext {
  readonly workspace: string;
  readonly repoSlug: string;
}

export interface BitbucketPullRequestInfo {
  readonly id: number;
  readonly title: string;
  readonly description?: string;
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly headSha: string;
  readonly workspace: string;
  readonly repoSlug: string;
  readonly webUrl: string;
  readonly cloneUrl: string;
  readonly isFromFork: boolean;
  readonly forkCloneUrl?: string;
}

export type BitbucketCommitStatusState = 'SUCCESSFUL' | 'FAILED' | 'INPROGRESS' | 'STOPPED';

export interface BitbucketCommitStatusOptions {
  readonly workspace: string;
  readonly repoSlug: string;
  readonly sha: string;
  readonly token: BitbucketResolvedToken;
  readonly state: BitbucketCommitStatusState;
  readonly description: string;
  readonly key?: string;
  readonly name?: string;
  readonly targetUrl?: string;
}

/**
 * Resolved Bitbucket auth: either a Bearer token (repository/workspace access token)
 * or Basic auth email/API-token credentials.
 */
export type BitbucketResolvedToken =
  | { readonly kind: 'bearer'; readonly token: string }
  | { readonly kind: 'basic'; readonly username: string; readonly password: string };

export interface BitbucketCommentInline {
  readonly path: string;
  readonly line?: number;
}

/* eslint-disable @typescript-eslint/naming-convention -- Bitbucket API field names (snake_case) */
export interface BitbucketComment {
  readonly id: number;
  readonly content?: { readonly raw?: string };
  readonly user?: { readonly display_name?: string; readonly nickname?: string };
  readonly parent?: { readonly id: number };
  readonly deleted?: boolean;
  readonly inline?: { readonly path?: string; readonly to?: number };
}

interface BitbucketCommentsPageResponse {
  readonly values: ReadonlyArray<BitbucketComment>;
  readonly next?: string;
}

interface BitbucketApiRepositoryLinks {
  readonly clone?: ReadonlyArray<{ readonly name?: string; readonly href?: string }>;
}

interface BitbucketApiPullRequestResponse {
  readonly id: number;
  readonly title: string;
  readonly description?: string;
  readonly source: {
    readonly branch: { readonly name: string };
    readonly commit?: { readonly hash: string };
    readonly repository?: {
      readonly full_name?: string;
      readonly links?: BitbucketApiRepositoryLinks;
    };
  };
  readonly destination: {
    readonly branch: { readonly name: string };
    readonly repository?: { readonly full_name?: string };
  };
  readonly links?: { readonly html?: { readonly href?: string } };
}
/* eslint-enable @typescript-eslint/naming-convention */

const bitbucketApiBase = 'https://api.bitbucket.org/2.0';

const bitbucketPrUrlRegex = /^https?:\/\/bitbucket\.org\/([^/]+)\/([^/]+)\/pull-requests\/(\d+)/;

const bitbucketHttpsRemoteRegex =
  /^https?:\/\/(?:[^@/]+@)?bitbucket\.org\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/;

const bitbucketSshUrlRemoteRegex =
  /^ssh:\/\/(?:[^@/]+@)?bitbucket\.org(?::\d+)?\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/;

const bitbucketScpRemoteRegex = /^(?:[^@/]+@)?bitbucket\.org:([^/]+)\/([^/]+?)(?:\.git)?\/?$/;

function tryDecodeUriComponent(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/**
 * Extract workspace and repo slug from a Bitbucket Cloud git remote URL. Supports HTTPS
 * (with or without a leading `user@`), SCP-style SSH (`git@bitbucket.org:ws/repo.git`),
 * and explicit `ssh://` remotes. Bitbucket Cloud has a single fixed host, unlike GitLab
 * or Azure DevOps, so there is no self-managed variant to account for.
 */
export function parseBitbucketRepoContextFromRemote(
  remoteUrl: string,
): BitbucketRepoContext | undefined {
  const httpsMatch = bitbucketHttpsRemoteRegex.exec(remoteUrl);
  if (httpsMatch) {
    const [, workspace, repoSlug] = httpsMatch;
    if (workspace && repoSlug) {
      return {
        workspace: tryDecodeUriComponent(workspace) ?? workspace,
        repoSlug: tryDecodeUriComponent(repoSlug) ?? repoSlug,
      };
    }
  }

  const sshUrlMatch = bitbucketSshUrlRemoteRegex.exec(remoteUrl);
  if (sshUrlMatch) {
    const [, workspace, repoSlug] = sshUrlMatch;
    if (workspace && repoSlug) {
      return {
        workspace: tryDecodeUriComponent(workspace) ?? workspace,
        repoSlug: tryDecodeUriComponent(repoSlug) ?? repoSlug,
      };
    }
  }

  const scpMatch = bitbucketScpRemoteRegex.exec(remoteUrl);
  if (scpMatch) {
    const [, workspace, repoSlug] = scpMatch;
    if (workspace && repoSlug) {
      return {
        workspace: tryDecodeUriComponent(workspace) ?? workspace,
        repoSlug: tryDecodeUriComponent(repoSlug) ?? repoSlug,
      };
    }
  }

  return undefined;
}

/**
 * Detects the Bitbucket workspace and repo slug from the git remote at `cwd`, falling
 * back to Bitbucket Pipelines' predefined `BITBUCKET_WORKSPACE`/`BITBUCKET_REPO_SLUG`
 * environment variables when the git remote can't be resolved.
 */
export function detectBitbucketRepoFromGitRemote(cwd?: string): BitbucketRepoContext {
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
      const parsed = parseBitbucketRepoContextFromRemote(remoteUrl);
      if (parsed) {
        return parsed;
      }
    }
  }

  const workspace = process.env['BITBUCKET_WORKSPACE'];
  const repoSlug = process.env['BITBUCKET_REPO_SLUG'];

  if (workspace && repoSlug) {
    return { workspace, repoSlug };
  }

  throw new Error(
    'Could not detect Bitbucket repository from git remote or environment variables. ' +
      'Make sure you are in a git repository with a Bitbucket remote, ' +
      'or pass a valid Bitbucket PR URL.',
  );
}

/**
 * Resolves Bitbucket auth in order of preference: explicit flag value / BITBUCKET_TOKEN
 * (a repository or workspace access token, sent as a Bearer token) → BITBUCKET_EMAIL +
 * BITBUCKET_API_TOKEN (Basic auth using an Atlassian account API token). App passwords
 * are not supported here: Atlassian retired them for Bitbucket Cloud on 2026-06-09 in
 * favor of scoped API tokens, authenticated the same way but with the account email as
 * the username.
 */
export function resolveBitbucketToken(explicitToken?: string): BitbucketResolvedToken | undefined {
  if (explicitToken) return { kind: 'bearer', token: explicitToken };

  const environmentToken = process.env['BITBUCKET_TOKEN'];
  if (environmentToken) return { kind: 'bearer', token: environmentToken };

  const email = process.env['BITBUCKET_EMAIL'];
  const apiToken = process.env['BITBUCKET_API_TOKEN'];
  if (email && apiToken) return { kind: 'basic', username: email, password: apiToken };

  return undefined;
}

function bitbucketAuthorizationValue(token: BitbucketResolvedToken): string {
  if (token.kind === 'bearer') {
    return `Bearer ${token.token}`;
  }
  const base64Auth = Buffer.from(`${token.username}:${token.password}`).toString('base64');
  return `Basic ${base64Auth}`;
}

function buildBitbucketHeaders(token: BitbucketResolvedToken): Record<string, string> {
  return {
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'User-Agent': 'tech-audit-tool',
    Authorization: bitbucketAuthorizationValue(token),
  };
}

/**
 * Build the `Authorization` header value used to authenticate `git clone`/`git fetch`
 * over HTTPS with Bitbucket credentials. Basic auth works directly with either
 * `email:api_token` or `x-token-auth:<access-token>` as the username:password
 * pair — the latter is Bitbucket's documented convention for authenticating git
 * operations with a repository/workspace access token that has no associated username.
 */
export function buildBitbucketGitAuthHeader(token: BitbucketResolvedToken): string {
  const username = token.kind === 'bearer' ? 'x-token-auth' : token.username;
  const password = token.kind === 'bearer' ? token.token : token.password;
  const base64Auth = Buffer.from(`${username}:${password}`).toString('base64');
  return `Basic ${base64Auth}`;
}

/**
 * Parse a Bitbucket Cloud pull request URL into its components.
 * Expected format: `https://bitbucket.org/<workspace>/<repo>/pull-requests/<id>`.
 */
export function parseBitbucketPrUrl(input: string): BitbucketPrInfo {
  const match = bitbucketPrUrlRegex.exec(input);
  if (!match) {
    throw new Error(
      `Invalid Bitbucket PR URL: ${input}. Expected format: ` +
        'https://bitbucket.org/<workspace>/<repo>/pull-requests/<id>',
    );
  }

  const [, workspace, repoSlug, prId] = match;
  if (!workspace || !repoSlug || !prId) {
    throw new Error(
      `Invalid Bitbucket PR URL: ${input}. Expected format: ` +
        'https://bitbucket.org/<workspace>/<repo>/pull-requests/<id>',
    );
  }

  return {
    workspace: tryDecodeUriComponent(workspace) ?? workspace,
    repoSlug: tryDecodeUriComponent(repoSlug) ?? repoSlug,
    prId: Number(prId),
  };
}

function repoApiBase(workspace: string, repoSlug: string): string {
  return `${bitbucketApiBase}/repositories/${encodeURIComponent(workspace)}/${encodeURIComponent(repoSlug)}`;
}

/**
 * Fetch PR metadata (title, branches, sha, web URL, fork status) via the Bitbucket Cloud
 * REST API 2.0.
 */
export async function fetchBitbucketPullRequestInfo(
  workspace: string,
  repoSlug: string,
  prId: number,
  token: BitbucketResolvedToken,
): Promise<BitbucketPullRequestInfo> {
  const apiUrl = `${repoApiBase(workspace, repoSlug)}/pullrequests/${String(prId)}`;

  const response = await fetch(apiUrl, { headers: buildBitbucketHeaders(token) });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Bitbucket API error: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }

  const data = (await response.json()) as BitbucketApiPullRequestResponse;

  const sourceFullName = data.source.repository?.full_name;
  const destinationFullName = data.destination.repository?.full_name;
  const isFromFork =
    sourceFullName !== undefined &&
    destinationFullName !== undefined &&
    sourceFullName !== destinationFullName;

  const forkCloneUrl = isFromFork
    ? data.source.repository?.links?.clone?.find((clone) => clone.name === 'https')?.href
    : undefined;

  return {
    id: data.id,
    title: data.title,
    ...(data.description ? { description: data.description } : {}),
    baseBranch: data.destination.branch.name,
    headBranch: data.source.branch.name,
    headSha: data.source.commit?.hash ?? '',
    workspace,
    repoSlug,
    webUrl:
      data.links?.html?.href ??
      `https://bitbucket.org/${workspace}/${repoSlug}/pull-requests/${String(prId)}`,
    cloneUrl: `https://bitbucket.org/${workspace}/${repoSlug}.git`,
    isFromFork,
    ...(forkCloneUrl ? { forkCloneUrl } : {}),
  };
}

/**
 * Parses a unified diff (as returned by Bitbucket's PR diff endpoint, or `git diff`) into
 * a map of file path to the set of line numbers (in the new/destination side) that are
 * part of the diff — i.e. valid anchor points for inline comments.
 */
export function parseBitbucketDiffToValidLines(
  diffText: string,
): ReadonlyMap<string, ReadonlySet<number>> {
  const result = new Map<string, Set<number>>();
  let currentFile: string | undefined;
  let currentValidLines = new Set<number>();
  let currentLine = 0;

  for (const line of diffText.split('\n')) {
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

/**
 * Fetch the PR's unified diff and parse it into per-file valid line sets for anchoring
 * inline comments. Returns an empty map (rather than throwing) when the API call fails,
 * so callers can fall back to a local `git diff`.
 */
export async function fetchBitbucketPrDiffLines(
  workspace: string,
  repoSlug: string,
  prId: number,
  token: BitbucketResolvedToken,
): Promise<ReadonlyMap<string, ReadonlySet<number>>> {
  const apiUrl = `${repoApiBase(workspace, repoSlug)}/pullrequests/${String(prId)}/diff`;

  const response = await fetch(apiUrl, {
    headers: {
      Accept: 'text/plain',
      'User-Agent': 'tech-audit-tool',
      Authorization: bitbucketAuthorizationValue(token),
    },
  });

  if (!response.ok) {
    return new Map();
  }

  const diffText = await response.text();
  return parseBitbucketDiffToValidLines(diffText);
}

const commentsPerPage = 100;
const maxCommentPages = 20;

/**
 * Fetch all (non-deleted) comments on a Bitbucket PR, paginated by following the
 * response's `next` link.
 */
export async function fetchBitbucketPrComments(
  workspace: string,
  repoSlug: string,
  prId: number,
  token: BitbucketResolvedToken,
): Promise<ReadonlyArray<BitbucketComment>> {
  const comments: Array<BitbucketComment> = [];
  let url: string | undefined =
    `${repoApiBase(workspace, repoSlug)}/pullrequests/${String(prId)}/comments?pagelen=${String(commentsPerPage)}`;

  for (let page = 0; page < maxCommentPages && url !== undefined; page++) {
    const response = await fetch(url, { headers: buildBitbucketHeaders(token) });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(
        `Bitbucket API error fetching comments: ${String(response.status)} ${response.statusText} - ${errorText}`,
      );
    }

    const pageData = (await response.json()) as BitbucketCommentsPageResponse;
    comments.push(...pageData.values.filter((comment) => !comment.deleted));
    url = pageData.next;
  }

  return comments;
}

/**
 * Create a new comment on a Bitbucket PR, optionally anchored to a file (and line) for
 * an inline comment. Omit `inline` to create a general (unpositioned) PR-level comment;
 * omit `inline.line` to anchor to a file without a specific line.
 */
export async function createBitbucketComment(
  workspace: string,
  repoSlug: string,
  prId: number,
  token: BitbucketResolvedToken,
  body: string,
  inline?: BitbucketCommentInline,
): Promise<BitbucketComment> {
  const apiUrl = `${repoApiBase(workspace, repoSlug)}/pullrequests/${String(prId)}/comments`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: buildBitbucketHeaders(token),
    body: JSON.stringify({
      content: { raw: body },
      ...(inline
        ? {
            inline: {
              path: inline.path,
              ...(inline.line === undefined ? {} : { to: inline.line }),
            },
          }
        : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Bitbucket API error creating comment: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }

  return (await response.json()) as BitbucketComment;
}

/**
 * Post a build status for a Bitbucket commit SHA (shown on the PR's commit list).
 */
export async function createBitbucketCommitStatus(
  options: BitbucketCommitStatusOptions,
): Promise<void> {
  const { workspace, repoSlug, sha, token, state, description, key, name, targetUrl } = options;

  const apiUrl = `${repoApiBase(workspace, repoSlug)}/commit/${encodeURIComponent(sha)}/statuses/build`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: buildBitbucketHeaders(token),
    body: JSON.stringify({
      state,
      key: key ?? 'tech-audit',
      name: name ?? 'tech-audit',
      description,
      ...(targetUrl ? { url: targetUrl } : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Bitbucket API error setting commit status: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }
}
