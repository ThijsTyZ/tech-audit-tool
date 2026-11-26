import { execFileSync } from 'node:child_process';

export interface AzurePrInfo {
  readonly organizationUrl: string;
  readonly project: string;
  readonly repo: string;
  readonly prNumber: number;
}

export interface AzureRepoContext {
  readonly organizationUrl: string;
  readonly project: string;
  readonly repo: string;
}

export interface AzurePrBranches {
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly title?: string;
  readonly description?: string;
}

export interface AzurePullRequestInfo {
  readonly number: number;
  readonly title: string;
  readonly description?: string;
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly headSha: string;
  readonly organizationUrl: string;
  readonly project: string;
  readonly repo: string;
  readonly cloneUrl: string;
  readonly isFromFork: boolean;
  readonly forkCloneUrl?: string;
}

export type AzurePrStatusState = 'error' | 'failed' | 'pending' | 'succeeded';

export interface AzurePrStatusOptions {
  readonly organizationUrl: string;
  readonly project: string;
  readonly repo: string;
  readonly prNumber: number;
  readonly token: string;
  readonly state: AzurePrStatusState;
  readonly description: string;
  readonly contextName?: string;
  readonly genre?: string;
  readonly targetUrl?: string;
}

export interface AzureThreadCommentInput {
  readonly content: string;
  readonly parentCommentId?: number;
  readonly commentType?: number;
}

export interface AzureThreadContextInput {
  readonly filePath: string;
  readonly rightFileStart?: { readonly line: number; readonly offset: number };
  readonly rightFileEnd?: { readonly line: number; readonly offset: number };
  readonly leftFileStart?: { readonly line: number; readonly offset: number };
  readonly leftFileEnd?: { readonly line: number; readonly offset: number };
}

export interface AzureCreateThreadInput {
  readonly comments: ReadonlyArray<AzureThreadCommentInput>;
  readonly status?: number; // 1 = Active, 2 = Fixed, 3 = WontFix, 4 = Closed, 5 = ByDesign, 6 = Pending
  readonly threadContext?: AzureThreadContextInput;
}

export interface AzureCommentResponse {
  readonly id: number;
  readonly parentCommentId?: number;
  readonly content?: string;
  readonly author?: {
    readonly displayName?: string;
    readonly uniqueName?: string;
  };
  readonly commentType?: number;
}

export interface AzureThreadResponse {
  readonly id: number;
  readonly status?: number;
  readonly comments?: ReadonlyArray<AzureCommentResponse>;
  readonly threadContext?: {
    readonly filePath?: string;
    readonly rightFileStart?: { readonly line: number; readonly offset: number };
    readonly rightFileEnd?: { readonly line: number; readonly offset: number };
  };
  readonly isDeleted?: boolean;
}

interface AzurePrShowResponse {
  readonly sourceRefName?: string;
  readonly targetRefName?: string;
  readonly title?: string;
  readonly description?: string;
}

interface AzureApiPullRequestResponse {
  readonly pullRequestId: number;
  readonly title: string;
  readonly description?: string;
  readonly sourceRefName: string;
  readonly targetRefName: string;
  readonly lastMergeSourceCommit?: { readonly commitId: string };
  readonly repository: {
    readonly id: string;
    readonly name: string;
    readonly remoteUrl: string;
    readonly webUrl?: string;
    readonly project: { readonly id: string; readonly name: string };
  };
  readonly forkSource?: {
    readonly repository: {
      readonly id: string;
      readonly name: string;
      readonly remoteUrl: string;
    };
  };
}

interface AzureApiIterationsResponse {
  readonly value: ReadonlyArray<{
    readonly id: number;
    readonly updatedDate?: string;
  }>;
}

interface AzureApiIterationChangesResponse {
  readonly changeEntries?: ReadonlyArray<{
    readonly changeId?: number;
    readonly item?: {
      readonly path?: string;
      readonly isFolder?: boolean;
    };
  }>;
  readonly nextTop?: number;
  readonly nextSkip?: number;
}

const azureDevOpsPrUrlRegex =
  /^https?:\/\/dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+)\/pullrequest\/(\d+)/;

const azureDevOpsOldPrUrlRegex =
  /^https?:\/\/([^.]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+)\/pullrequest\/(\d+)/;

const azureRefHeadsPrefix = /^refs\/heads\//;

const azureDevOpsHttpsRemoteRegex =
  // eslint-disable-next-line sonarjs/super-linear-regex -- matched against one git remote URL
  /(?:https?:\/\/)?(?:[^@/]+@)?dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+?)(?:\.git)?$/;

const visualStudioHttpsRemoteRegex =
  // eslint-disable-next-line sonarjs/super-linear-regex -- matched against one git remote URL
  /(?:https?:\/\/)?(?:[^@/]+@)?([^./]+)\.visualstudio\.com\/(?:DefaultCollection\/)?([^/]+)\/_git\/([^/]+?)(?:\.git)?$/;

const azureDevOpsSshRemoteRegex =
  /ssh\.dev\.azure\.com[:/]v3\/([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?$/;

const visualStudioSshRemoteRegex =
  // eslint-disable-next-line sonarjs/super-linear-regex -- matched against one git remote URL
  /(?:ssh:\/\/)?(?:[^@/]+@)?vs-ssh\.visualstudio\.com[:/]v3\/([^/]+)\/([^/]+)\/([^/]+?)(?:\.git)?$/;

/**
 * Decode a URL-encoded segment, returning undefined when the value contains a
 * malformed percent-escape sequence (which would make `decodeURIComponent` throw
 * a `URIError`).
 */
function tryDecodeUriComponent(value: string): string | undefined {
  try {
    return decodeURIComponent(value);
  } catch {
    return undefined;
  }
}

/**
 * Strips leading/trailing slashes and normalizes organization URL to https://dev.azure.com/<org>
 */
export function normalizeOrganizationUrl(rawUrlOrOrg: string): string {
  let trimmed = rawUrlOrOrg.trim();
  while (trimmed.endsWith('/')) {
    trimmed = trimmed.slice(0, -1);
  }
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed;
  }
  return `https://dev.azure.com/${trimmed}`;
}

/**
 * Build Authorization header for Azure DevOps API requests.
 * Supports PATs (Basic Auth with empty username) and Bearer tokens.
 */
export function buildAzureAuthHeader(token: string): string {
  const trimmed = token.trim();
  if (trimmed.startsWith('Bearer ') || trimmed.startsWith('bearer ')) {
    return trimmed;
  }
  if (trimmed.startsWith('Basic ') || trimmed.startsWith('basic ')) {
    return trimmed;
  }
  if (trimmed.split('.').length === 3) {
    return `Bearer ${trimmed}`;
  }
  const base64Auth = Buffer.from(`:${trimmed}`).toString('base64');
  return `Basic ${base64Auth}`;
}

/**
 * Extract the repository name from an Azure DevOps git remote URL.
 * Returns undefined when the remote does not point to Azure DevOps.
 */
export function parseAzureRepoFromRemote(remoteUrl: string): string | undefined {
  const match =
    azureDevOpsHttpsRemoteRegex.exec(remoteUrl) ??
    visualStudioHttpsRemoteRegex.exec(remoteUrl) ??
    azureDevOpsSshRemoteRegex.exec(remoteUrl) ??
    visualStudioSshRemoteRegex.exec(remoteUrl);
  const rawRepo = match?.[3];
  if (!rawRepo) {
    return undefined;
  }
  return tryDecodeUriComponent(rawRepo) ?? rawRepo;
}

/**
 * Extract the organization, project, and repository from an Azure DevOps git remote URL.
 * Returns undefined when the remote does not point to Azure DevOps.
 */
export function parseAzureRepoContextFromRemote(remoteUrl: string): AzureRepoContext | undefined {
  const devOpsHttpsMatch = azureDevOpsHttpsRemoteRegex.exec(remoteUrl);
  if (devOpsHttpsMatch) {
    const [, org, project, repo] = devOpsHttpsMatch;
    if (org && project && repo) {
      const decodedOrg = tryDecodeUriComponent(org) ?? org;
      const decodedProject = tryDecodeUriComponent(project) ?? project;
      const decodedRepo = tryDecodeUriComponent(repo) ?? repo;
      return {
        organizationUrl: `https://dev.azure.com/${decodedOrg}`,
        project: decodedProject,
        repo: decodedRepo,
      };
    }
  }

  const vsHttpsMatch = visualStudioHttpsRemoteRegex.exec(remoteUrl);
  if (vsHttpsMatch) {
    const [, org, project, repo] = vsHttpsMatch;
    if (org && project && repo) {
      const decodedOrg = tryDecodeUriComponent(org) ?? org;
      const decodedProject = tryDecodeUriComponent(project) ?? project;
      const decodedRepo = tryDecodeUriComponent(repo) ?? repo;
      return {
        organizationUrl: `https://${decodedOrg}.visualstudio.com`,
        project: decodedProject,
        repo: decodedRepo,
      };
    }
  }

  const devOpsSshMatch = azureDevOpsSshRemoteRegex.exec(remoteUrl);
  if (devOpsSshMatch) {
    const [, org, project, repo] = devOpsSshMatch;
    if (org && project && repo) {
      const decodedOrg = tryDecodeUriComponent(org) ?? org;
      const decodedProject = tryDecodeUriComponent(project) ?? project;
      const decodedRepo = tryDecodeUriComponent(repo) ?? repo;
      return {
        organizationUrl: `https://dev.azure.com/${decodedOrg}`,
        project: decodedProject,
        repo: decodedRepo,
      };
    }
  }

  const vsSshMatch = visualStudioSshRemoteRegex.exec(remoteUrl);
  if (vsSshMatch) {
    const [, org, project, repo] = vsSshMatch;
    if (org && project && repo) {
      const decodedOrg = tryDecodeUriComponent(org) ?? org;
      const decodedProject = tryDecodeUriComponent(project) ?? project;
      const decodedRepo = tryDecodeUriComponent(repo) ?? repo;
      return {
        organizationUrl: `https://${decodedOrg}.visualstudio.com`,
        project: decodedProject,
        repo: decodedRepo,
      };
    }
  }

  return undefined;
}

/**
 * Detects Azure DevOps organization, project, and repo from the git remote at `cwd`,
 * falling back to Azure Pipelines environment variables when git remote can't be resolved.
 */
export function detectAzureRepoFromGitRemote(cwd?: string): AzureRepoContext {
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
      const parsed = parseAzureRepoContextFromRemote(remoteUrl);
      if (parsed) {
        return parsed;
      }
    }
  }

  const collectionUri =
    process.env['SYSTEM_TEAMFOUNDATIONCOLLECTIONURI'] ?? process.env['SYSTEM_COLLECTIONURI'];
  const project = process.env['SYSTEM_TEAMPROJECT'];
  const repoName = process.env['BUILD_REPOSITORY_NAME'];

  if (collectionUri && project && repoName) {
    const cleanRepo = repoName.includes('/') ? (repoName.split('/').pop() ?? repoName) : repoName;
    return {
      organizationUrl: normalizeOrganizationUrl(collectionUri),
      project,
      repo: cleanRepo,
    };
  }

  throw new Error(
    'Could not detect Azure DevOps repository from git remote or environment variables. ' +
      'Make sure you are in a git repository with an Azure DevOps remote, ' +
      'or pass a valid Azure DevOps PR URL.',
  );
}

/**
 * Resolves an Azure DevOps token in order of preference:
 * explicit flag value → AZURE_DEVOPS_TOKEN → AZURE_DEVOPS_EXT_PAT → AZURE_TOKEN →
 * SYSTEM_ACCESSTOKEN (Azure Pipelines) → `az account get-access-token`.
 * Returns undefined when no token can be found.
 */
export function resolveAzureDevOpsToken(explicitToken?: string): string | undefined {
  if (explicitToken) return explicitToken;

  const environmentToken =
    process.env['AZURE_DEVOPS_TOKEN'] ??
    process.env['AZURE_DEVOPS_EXT_PAT'] ??
    process.env['AZURE_TOKEN'] ??
    process.env['SYSTEM_ACCESSTOKEN'];

  if (environmentToken) return environmentToken;

  try {
    const stdout = execFileSync(
      'az',
      ['account', 'get-access-token', '--resource', '499b84ac-1321-427f-aa17-267ca6975798'],
      { encoding: 'utf8' },
    );
    const parsed = JSON.parse(stdout) as { readonly accessToken?: string };
    if (parsed.accessToken) {
      return parsed.accessToken;
    }
  } catch {
    // az CLI not installed or not authenticated
  }

  return undefined;
}

/**
 * Strip the `refs/heads/` prefix from an Azure DevOps ref name.
 * `refs/heads/feature/foo` → `feature/foo`.
 */
export function stripRefsHeads(refName: string): string {
  return refName.replace(azureRefHeadsPrefix, '');
}

/**
 * Parse an Azure DevOps pull request URL into its components.
 * Expected format:
 * `https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>` or
 * `https://<org>.visualstudio.com/<project>/_git/<repo>/pullrequest/<id>`.
 * Project and repo segments are URL-decoded (they may contain encoded spaces).
 */
export function parseAzureDevOpsPrUrl(input: string): AzurePrInfo {
  const match = azureDevOpsPrUrlRegex.exec(input);
  if (match) {
    const organization = match[1] === undefined ? undefined : tryDecodeUriComponent(match[1]);
    const project = match[2] === undefined ? undefined : tryDecodeUriComponent(match[2]);
    const repo = match[3] === undefined ? undefined : tryDecodeUriComponent(match[3]);

    if (organization && project && repo && match[4]) {
      return {
        organizationUrl: `https://dev.azure.com/${organization}`,
        project,
        repo,
        prNumber: Number(match[4]),
      };
    }
  }

  const oldMatch = azureDevOpsOldPrUrlRegex.exec(input);
  if (oldMatch) {
    const organization = oldMatch[1] === undefined ? undefined : tryDecodeUriComponent(oldMatch[1]);
    const project = oldMatch[2] === undefined ? undefined : tryDecodeUriComponent(oldMatch[2]);
    const repo = oldMatch[3] === undefined ? undefined : tryDecodeUriComponent(oldMatch[3]);

    if (organization && project && repo && oldMatch[4]) {
      return {
        organizationUrl: `https://${organization}.visualstudio.com`,
        project,
        repo,
        prNumber: Number(oldMatch[4]),
      };
    }
  }

  throw new Error(
    `Invalid Azure DevOps PR URL: ${input}. Expected format: ` +
      'https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>',
  );
}

/**
 * Fetch PR metadata (title, branches, sha, cloneUrl) via Azure DevOps REST API.
 */
export async function fetchAzurePullRequestInfo(
  organizationUrl: string,
  project: string,
  repo: string,
  prNumber: number,
  token: string,
): Promise<AzurePullRequestInfo> {
  const encodedProject = encodeURIComponent(project);
  const encodedRepo = encodeURIComponent(repo);
  const apiUrl = `${organizationUrl}/${encodedProject}/_apis/git/repositories/${encodedRepo}/pullRequests/${String(prNumber)}?api-version=7.1-preview.1`;

  const response = await fetch(apiUrl, {
    headers: {
      Accept: 'application/json',
      Authorization: buildAzureAuthHeader(token),
      'User-Agent': 'tech-audit-tool',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Azure DevOps API error: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }

  const data = (await response.json()) as AzureApiPullRequestResponse;

  const baseBranch = stripRefsHeads(data.targetRefName);
  const headBranch = stripRefsHeads(data.sourceRefName);
  const headSha = data.lastMergeSourceCommit?.commitId ?? '';
  const cloneUrl = data.repository.remoteUrl;
  const isFromFork = data.forkSource !== undefined;
  const forkCloneUrl = data.forkSource?.repository.remoteUrl;

  return {
    number: data.pullRequestId,
    title: data.title,
    ...(data.description ? { description: data.description } : {}),
    baseBranch,
    headBranch,
    headSha,
    organizationUrl,
    project,
    repo,
    cloneUrl,
    isFromFork,
    ...(forkCloneUrl ? { forkCloneUrl } : {}),
  };
}

/**
 * Fetch list of files changed in the PR from Azure DevOps REST API.
 */
export async function fetchAzurePrChangedFiles(
  organizationUrl: string,
  project: string,
  repo: string,
  prNumber: number,
  token: string,
): Promise<ReadonlySet<string>> {
  const encodedProject = encodeURIComponent(project);
  const encodedRepo = encodeURIComponent(repo);
  const iterationsUrl = `${organizationUrl}/${encodedProject}/_apis/git/repositories/${encodedRepo}/pullRequests/${String(prNumber)}/iterations?api-version=7.1-preview.1`;

  const response = await fetch(iterationsUrl, {
    headers: {
      Accept: 'application/json',
      Authorization: buildAzureAuthHeader(token),
      'User-Agent': 'tech-audit-tool',
    },
  });

  if (!response.ok) {
    return new Set<string>();
  }

  const iterationsData = (await response.json()) as AzureApiIterationsResponse;
  if (iterationsData.value.length === 0) {
    return new Set<string>();
  }

  const latestIterationId = iterationsData.value.at(-1)?.id;
  if (latestIterationId === undefined) {
    return new Set<string>();
  }

  const changedFiles = new Set<string>();
  let nextSkip: number | undefined;
  let nextTop: number | undefined;
  const maxPages = 50;

  for (let page = 0; page < maxPages; page++) {
    let changesUrl = `${organizationUrl}/${encodedProject}/_apis/git/repositories/${encodedRepo}/pullRequests/${String(prNumber)}/iterations/${String(latestIterationId)}/changes?api-version=7.1-preview.1`;
    if (nextSkip !== undefined) {
      changesUrl += `&$skip=${String(nextSkip)}`;
    }
    if (nextTop !== undefined) {
      changesUrl += `&$top=${String(nextTop)}`;
    }

    const changesResponse = await fetch(changesUrl, {
      headers: {
        Accept: 'application/json',
        Authorization: buildAzureAuthHeader(token),
        'User-Agent': 'tech-audit-tool',
      },
    });

    if (!changesResponse.ok) {
      break;
    }

    const changesData = (await changesResponse.json()) as AzureApiIterationChangesResponse;
    const entries = changesData.changeEntries ?? [];

    for (const entry of entries) {
      if (entry.item?.path && !entry.item.isFolder) {
        // Azure paths start with '/', strip leading slash for consistency with local paths
        const normalizedPath = entry.item.path.replace(/^\//, '');
        changedFiles.add(normalizedPath);
      }
    }

    if (changesData.nextSkip !== undefined && changesData.nextSkip > (nextSkip ?? 0)) {
      nextSkip = changesData.nextSkip;
      nextTop = changesData.nextTop;
    } else {
      break;
    }
  }

  return changedFiles;
}

/**
 * Fetch existing comment threads from an Azure DevOps PR.
 */
export async function fetchAzurePrThreads(
  organizationUrl: string,
  project: string,
  repo: string,
  prNumber: number,
  token: string,
): Promise<ReadonlyArray<AzureThreadResponse>> {
  const encodedProject = encodeURIComponent(project);
  const encodedRepo = encodeURIComponent(repo);
  const apiUrl = `${organizationUrl}/${encodedProject}/_apis/git/repositories/${encodedRepo}/pullRequests/${String(prNumber)}/threads?api-version=7.1-preview.1`;

  const response = await fetch(apiUrl, {
    headers: {
      Accept: 'application/json',
      Authorization: buildAzureAuthHeader(token),
      'User-Agent': 'tech-audit-tool',
    },
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Azure DevOps API error fetching threads: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }

  const data = (await response.json()) as { readonly value: ReadonlyArray<AzureThreadResponse> };
  return data.value.filter((thread) => !thread.isDeleted);
}

/**
 * Create a new comment thread on an Azure DevOps PR.
 */
export async function createAzurePrThread(
  organizationUrl: string,
  project: string,
  repo: string,
  prNumber: number,
  token: string,
  threadData: AzureCreateThreadInput,
): Promise<AzureThreadResponse> {
  const encodedProject = encodeURIComponent(project);
  const encodedRepo = encodeURIComponent(repo);
  const apiUrl = `${organizationUrl}/${encodedProject}/_apis/git/repositories/${encodedRepo}/pullRequests/${String(prNumber)}/threads?api-version=7.1-preview.1`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: buildAzureAuthHeader(token),
      'Content-Type': 'application/json',
      'User-Agent': 'tech-audit-tool',
    },
    body: JSON.stringify({
      comments: threadData.comments.map((comment) => ({
        parentCommentId: comment.parentCommentId ?? 0,
        content: comment.content,
        commentType: comment.commentType ?? 1,
      })),
      status: threadData.status ?? 1,
      ...(threadData.threadContext ? { threadContext: threadData.threadContext } : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Azure DevOps API error creating thread: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }

  return (await response.json()) as AzureThreadResponse;
}

/**
 * Post a status check to an Azure DevOps Pull Request.
 */
export async function createAzurePullRequestStatus(options: AzurePrStatusOptions): Promise<void> {
  const {
    organizationUrl,
    project,
    repo,
    prNumber,
    token,
    state,
    description,
    contextName,
    genre,
    targetUrl,
  } = options;

  const encodedProject = encodeURIComponent(project);
  const encodedRepo = encodeURIComponent(repo);
  const apiUrl = `${organizationUrl}/${encodedProject}/_apis/git/repositories/${encodedRepo}/pullRequests/${String(prNumber)}/statuses?api-version=7.1-preview.1`;

  const response = await fetch(apiUrl, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      Authorization: buildAzureAuthHeader(token),
      'Content-Type': 'application/json',
      'User-Agent': 'tech-audit-tool',
    },
    body: JSON.stringify({
      state,
      description,
      context: {
        name: contextName ?? 'tech-audit',
        genre: genre ?? 'continuous-integration',
      },
      ...(targetUrl ? { targetUrl } : {}),
    }),
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(
      `Azure DevOps API error setting PR status: ${String(response.status)} ${response.statusText} - ${errorText}`,
    );
  }
}

/**
 * Fetch PR base/head branch names (plus title and description) using the `az` CLI.
 * Requires the azure-devops extension (`az extension add --name azure-devops`) and a
 * logged-in session (`az login`). Returns undefined if `az` is unavailable or the
 * command fails.
 */
export function fetchAzurePrBranchesWithAzCli(
  prNumber: number,
  organizationUrl: string,
  cwd: string,
): AzurePrBranches | undefined {
  try {
    const stdout = execFileSync(
      // eslint-disable-next-line sonarjs/no-os-command-from-path
      'az',
      [
        'repos',
        'pr',
        'show',
        '--id',
        String(prNumber),
        '--org',
        organizationUrl,
        '--output',
        'json',
      ],
      { cwd, encoding: 'utf8' },
    );
    const data = JSON.parse(stdout) as AzurePrShowResponse;
    if (!data.sourceRefName || !data.targetRefName) {
      return undefined;
    }
    return {
      baseBranch: stripRefsHeads(data.targetRefName),
      headBranch: stripRefsHeads(data.sourceRefName),
      ...(data.title ? { title: data.title } : {}),
      ...(data.description ? { description: data.description } : {}),
    };
  } catch {
    return undefined;
  }
}
