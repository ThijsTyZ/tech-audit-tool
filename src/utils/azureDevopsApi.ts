import { execFileSync } from 'node:child_process';

export interface AzurePrInfo {
  readonly organizationUrl: string;
  readonly project: string;
  readonly repo: string;
  readonly prNumber: number;
}

export interface AzurePrBranches {
  readonly baseBranch: string;
  readonly headBranch: string;
  readonly title?: string;
  readonly description?: string;
}

interface AzurePrShowResponse {
  readonly sourceRefName?: string;
  readonly targetRefName?: string;
  readonly title?: string;
  readonly description?: string;
}

const azureDevOpsPrUrlRegex =
  /^https?:\/\/dev\.azure\.com\/([^/]+)\/([^/]+)\/_git\/([^/]+)\/pullrequest\/(\d+)/;

const azureRefHeadsPrefix = /^refs\/heads\//;

// Matches the repo name in an Azure DevOps git remote URL, for both HTTPS
// (`https://<org>@dev.azure.com/<org>/<project>/_git/<repo>`) and SSH
// (`git@ssh.dev.azure.com:v3/<org>/<project>/<repo>`) forms.
const azureHttpsRemoteRegex = /dev\.azure\.com\/[^/]+\/[^/]+\/_git\/([^/]+?)(?:\.git)?$/;
const azureSshRemoteRegex = /ssh\.dev\.azure\.com[:/]v3\/[^/]+\/[^/]+\/([^/]+?)(?:\.git)?$/;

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
 * Extract the repository name from an Azure DevOps git remote URL.
 * Returns undefined when the remote does not point to Azure DevOps.
 */
export function parseAzureRepoFromRemote(remoteUrl: string): string | undefined {
  const match = azureHttpsRemoteRegex.exec(remoteUrl) ?? azureSshRemoteRegex.exec(remoteUrl);
  if (!match?.[1]) {
    return undefined;
  }
  // Fall back to the raw value when the segment is not decodable so project
  // discovery never crashes on a malformed remote URL.
  return tryDecodeUriComponent(match[1]) ?? match[1];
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
 * `https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>`.
 * Project and repo segments are URL-decoded (they may contain encoded spaces).
 */
export function parseAzureDevOpsPrUrl(input: string): AzurePrInfo {
  const match = azureDevOpsPrUrlRegex.exec(input);
  // Decode each captured segment; a malformed percent-escape yields undefined so
  // it surfaces as the same "Invalid Azure DevOps PR URL" error below.
  const organization = match?.[1] === undefined ? undefined : tryDecodeUriComponent(match[1]);
  const project = match?.[2] === undefined ? undefined : tryDecodeUriComponent(match[2]);
  const repo = match?.[3] === undefined ? undefined : tryDecodeUriComponent(match[3]);

  if (organization && project && repo && match?.[4]) {
    return {
      organizationUrl: `https://dev.azure.com/${organization}`,
      project,
      repo,
      prNumber: Number(match[4]),
    };
  }

  throw new Error(
    `Invalid Azure DevOps PR URL: ${input}. Expected format: ` +
      'https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/<id>',
  );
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
