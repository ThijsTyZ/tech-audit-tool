import {
  type AzureThreadContextInput,
  type AzureRepoContext,
  type AzureThreadResponse,
  createAzurePrThread,
  detectAzureRepoFromGitRemote,
  fetchAzurePrBranchesWithAzCli,
  fetchAzurePrChangedFiles,
  fetchAzurePrThreads,
  fetchAzurePullRequestInfo,
} from '../utils/azureDevopsApi';
import {
  createPrReporter,
  extractIssueMarkers,
  type FalsePositiveMark,
  formatReportCommentBody,
  matchFalsePositiveFingerprint,
  matchFalsePositiveReason,
  publishSequentially,
  type PrReporter,
} from './pr/BasePrReporter';
import { fetchLocalDiffLines, resolveLocalHeadSha } from './pr/localGitDiff';

export {
  type BatchPostResult,
  buildFalsePositiveMarker,
  buildIssueMarker,
  type CommentPlacement,
  type FalsePositiveMark,
  type InlinePoster,
  type PlannedComment,
  type PostPlan,
} from './pr/BasePrReporter';

function normalizeAzurePath(filePath: string): string {
  return filePath.startsWith('/') ? filePath : `/${filePath}`;
}

function buildAzurePermalink(
  repoContext: AzureRepoContext,
  commitSha: string,
  filePath: string,
  line?: number,
): string {
  const encodedPath = encodeURIComponent(normalizeAzurePath(filePath));
  const lineQuery = line === undefined ? '' : `&line=${String(line)}&lineEnd=${String(line)}`;
  return `${repoContext.organizationUrl}/${encodeURIComponent(repoContext.project)}/_git/${encodeURIComponent(repoContext.repo)}?path=${encodedPath}&version=GC${commitSha}${lineQuery}`;
}

async function getDiffLines(
  projectRoot: string | undefined,
  repoContext: AzureRepoContext,
  prNumber: number,
  token: string,
  baseBranch?: string,
  headSha?: string,
): Promise<ReadonlyMap<string, ReadonlySet<number>>> {
  // First try local git diff if projectRoot is present
  const localDiffLines = await fetchLocalDiffLines(projectRoot, baseBranch, headSha);
  if (localDiffLines !== undefined) {
    return localDiffLines;
  }

  // Fallback: fetch changed files via Azure DevOps REST API
  try {
    const changedFiles = await fetchAzurePrChangedFiles(
      repoContext.organizationUrl,
      repoContext.project,
      repoContext.repo,
      prNumber,
      token,
    );
    const result = new Map<string, ReadonlySet<number>>();
    for (const file of changedFiles) {
      // Empty set means file is changed, but specific diff lines not known (places as 'file')
      result.set(file, new Set());
    }
    return result;
  } catch {
    return new Map();
  }
}

export function extractExistingMarkers(
  threads: ReadonlyArray<AzureThreadResponse>,
): ReadonlySet<string> {
  return extractIssueMarkers(
    threads.flatMap((thread) =>
      (thread.comments ?? []).flatMap((comment) => (comment.content ? [comment.content] : [])),
    ),
  );
}

export function findFalsePositiveMarksFromThreads(
  threads: ReadonlyArray<AzureThreadResponse>,
): ReadonlyArray<FalsePositiveMark> {
  const marks: Array<FalsePositiveMark> = [];

  for (const thread of threads) {
    if (!thread.comments || thread.comments.length < 2) continue;

    const parentComment = thread.comments.find(
      (comment) => comment.parentCommentId === 0 || comment.parentCommentId === undefined,
    );
    if (!parentComment?.content) continue;

    const fingerprint = matchFalsePositiveFingerprint(parentComment.content);
    if (!fingerprint) continue;

    for (const comment of thread.comments) {
      if (comment.id === parentComment.id || !comment.content) continue;

      const reason = matchFalsePositiveReason(comment.content);
      if (reason !== undefined) {
        marks.push({
          fingerprint,
          reason,
          markedBy:
            comment.author?.displayName ?? comment.author?.uniqueName ?? 'Azure DevOps User',
        });
      }
    }
  }

  return marks;
}

export const azureDevOpsPrReporter: PrReporter<string> = createPrReporter({
  getPullRequestUrl(pullRequestNumber: string, projectRoot?: string): Promise<string> {
    const repoContext = detectAzureRepoFromGitRemote(projectRoot);
    const encodedProject = encodeURIComponent(repoContext.project);
    const encodedRepo = encodeURIComponent(repoContext.repo);
    return Promise.resolve(
      `${repoContext.organizationUrl}/${encodedProject}/_git/${encodedRepo}/pullrequest/${pullRequestNumber}`,
    );
  },

  async postReport(markdownReport, projectName, token, pullRequestNumber, projectRoot) {
    const repoContext = detectAzureRepoFromGitRemote(projectRoot);
    await createAzurePrThread(
      repoContext.organizationUrl,
      repoContext.project,
      repoContext.repo,
      Number(pullRequestNumber),
      token,
      {
        comments: [
          { content: formatReportCommentBody(projectName, markdownReport), commentType: 1 },
        ],
        status: 1,
      },
    );
  },

  async createAdapter(token, pullRequestNumber, projectRoot) {
    const repoContext = detectAzureRepoFromGitRemote(projectRoot);
    const prNumber = Number(pullRequestNumber);

    let commitSha = '';
    let baseBranch: string | undefined;
    try {
      const prInfo = await fetchAzurePullRequestInfo(
        repoContext.organizationUrl,
        repoContext.project,
        repoContext.repo,
        prNumber,
        token,
      );
      commitSha = prInfo.headSha;
      baseBranch = prInfo.baseBranch;
    } catch {
      // Fallback: try az CLI if local
      if (projectRoot) {
        const branches = fetchAzurePrBranchesWithAzCli(
          prNumber,
          repoContext.organizationUrl,
          projectRoot,
        );
        if (branches) {
          baseBranch = branches.baseBranch;
          commitSha = await resolveLocalHeadSha(projectRoot);
        }
      }
    }

    const [diffLines, existingThreads] = await Promise.all([
      getDiffLines(projectRoot, repoContext, prNumber, token, baseBranch, commitSha),
      fetchAzurePrThreads(
        repoContext.organizationUrl,
        repoContext.project,
        repoContext.repo,
        prNumber,
        token,
      ).catch(() => [] as ReadonlyArray<AzureThreadResponse>),
    ]);

    async function postThread(
      body: string,
      threadContext?: AzureThreadContextInput,
    ): Promise<void> {
      await createAzurePrThread(
        repoContext.organizationUrl,
        repoContext.project,
        repoContext.repo,
        prNumber,
        token,
        {
          comments: [{ content: body, commentType: 1 }],
          status: 1,
          ...(threadContext === undefined ? {} : { threadContext }),
        },
      );
    }

    return {
      diffLines,
      existingMarkers: extractExistingMarkers(existingThreads),
      format: {
        buildPermalink: (filePath: string, line?: number): string =>
          buildAzurePermalink(repoContext, commitSha, filePath, line),
        falsePositiveHint: 'reply `/tech-audit false-positive: <reason>`',
        canUseSuggestionBlocks: false,
      },
      canPostPositionedComments: true,
      summaryStyle: 'perIssue',
      changeRequestLabel: 'PR',
      summaryTarget: 'PR summary thread',
      publish: (comments) =>
        publishSequentially(comments, {
          postInline: (issue, body) =>
            postThread(body, {
              filePath: normalizeAzurePath(issue.filePath),
              rightFileStart: { line: issue.line, offset: 1 },
              rightFileEnd: { line: issue.line, offset: 1 },
            }),
          postFileLevel: (issue, body) =>
            postThread(body, { filePath: normalizeAzurePath(issue.filePath) }),
          postGeneral: (body) => postThread(body),
        }),
    };
  },
});

export async function collectFalsePositiveMarks(
  organizationUrl: string,
  project: string,
  repo: string,
  pullRequestNumber: string,
  token: string,
): Promise<ReadonlyArray<FalsePositiveMark>> {
  try {
    const threads = await fetchAzurePrThreads(
      organizationUrl,
      project,
      repo,
      Number(pullRequestNumber),
      token,
    );
    return findFalsePositiveMarksFromThreads(threads);
  } catch {
    return [];
  }
}
