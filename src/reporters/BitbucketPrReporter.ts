import {
  type BitbucketComment,
  type BitbucketRepoContext,
  type BitbucketResolvedToken,
  createBitbucketComment,
  detectBitbucketRepoFromGitRemote,
  fetchBitbucketPrComments,
  fetchBitbucketPrDiffLines,
  fetchBitbucketPullRequestInfo,
} from '../utils/bitbucketApi';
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

function buildBitbucketPermalink(
  repoContext: BitbucketRepoContext,
  commitSha: string,
  filePath: string,
  line?: number,
): string {
  const lineFragment = line === undefined ? '' : `#lines-${String(line)}`;
  return `https://bitbucket.org/${repoContext.workspace}/${repoContext.repoSlug}/src/${commitSha}/${filePath}${lineFragment}`;
}

async function getDiffLines(
  projectRoot: string | undefined,
  repoContext: BitbucketRepoContext,
  prId: number,
  token: BitbucketResolvedToken,
  baseBranch: string | undefined,
  headSha: string | undefined,
): Promise<ReadonlyMap<string, ReadonlySet<number>>> {
  const remote = await fetchBitbucketPrDiffLines(
    repoContext.workspace,
    repoContext.repoSlug,
    prId,
    token,
  );
  if (remote.size > 0) {
    return remote;
  }

  // Fallback: local git diff, if a checkout is present
  return (await fetchLocalDiffLines(projectRoot, baseBranch, headSha)) ?? new Map();
}

export function extractExistingMarkers(
  comments: ReadonlyArray<BitbucketComment>,
): ReadonlySet<string> {
  return extractIssueMarkers(
    comments.flatMap((comment) => (comment.content?.raw ? [comment.content.raw] : [])),
  );
}

export function findFalsePositiveMarksFromComments(
  comments: ReadonlyArray<BitbucketComment>,
): ReadonlyArray<FalsePositiveMark> {
  const marks: Array<FalsePositiveMark> = [];

  for (const comment of comments) {
    const body = comment.content?.raw;
    if (!body) continue;

    const fingerprint = matchFalsePositiveFingerprint(body);
    if (!fingerprint) continue;

    for (const candidate of comments) {
      if (candidate.parent?.id !== comment.id || candidate.id === comment.id) continue;
      const replyBody = candidate.content?.raw;
      if (!replyBody) continue;

      const reason = matchFalsePositiveReason(replyBody);
      if (reason !== undefined) {
        marks.push({
          fingerprint,
          reason,
          markedBy: candidate.user?.display_name ?? candidate.user?.nickname ?? 'Bitbucket User',
        });
      }
    }
  }

  return marks;
}

export const bitbucketPrReporter: PrReporter<BitbucketResolvedToken> = createPrReporter({
  getPullRequestUrl(pullRequestNumber: string, projectRoot?: string): Promise<string> {
    const repoContext = detectBitbucketRepoFromGitRemote(projectRoot);
    return Promise.resolve(
      `https://bitbucket.org/${repoContext.workspace}/${repoContext.repoSlug}/pull-requests/${pullRequestNumber}`,
    );
  },

  async postReport(markdownReport, projectName, token, pullRequestNumber, projectRoot) {
    const repoContext = detectBitbucketRepoFromGitRemote(projectRoot);
    await createBitbucketComment(
      repoContext.workspace,
      repoContext.repoSlug,
      Number(pullRequestNumber),
      token,
      formatReportCommentBody(projectName, markdownReport),
    );
  },

  async createAdapter(token, pullRequestNumber, projectRoot) {
    const repoContext = detectBitbucketRepoFromGitRemote(projectRoot);
    const prId = Number(pullRequestNumber);

    let commitSha = '';
    let baseBranch: string | undefined;
    try {
      const prInfo = await fetchBitbucketPullRequestInfo(
        repoContext.workspace,
        repoContext.repoSlug,
        prId,
        token,
      );
      commitSha = prInfo.headSha;
      baseBranch = prInfo.baseBranch;
    } catch {
      // No CLI fallback for Bitbucket (unlike glab/az) — fall back to local HEAD only.
      if (projectRoot) {
        commitSha = await resolveLocalHeadSha(projectRoot);
      }
    }

    // Comments must fetch successfully: swallowing a transient error or missing read
    // permission here would make dedup see no existing markers and repost every issue
    // on the next run, so a failure here aborts the whole posting operation instead
    // (callers already wrap createInlinePoster in a try/catch).
    const [diffLines, existingComments] = await Promise.all([
      getDiffLines(projectRoot, repoContext, prId, token, baseBranch, commitSha),
      fetchBitbucketPrComments(repoContext.workspace, repoContext.repoSlug, prId, token),
    ]);

    async function postGeneralComment(body: string): Promise<void> {
      await createBitbucketComment(repoContext.workspace, repoContext.repoSlug, prId, token, body);
    }

    return {
      diffLines,
      existingMarkers: extractExistingMarkers(existingComments),
      format: {
        buildPermalink: (filePath: string, line?: number): string =>
          buildBitbucketPermalink(repoContext, commitSha, filePath, line),
        falsePositiveHint: 'reply `/tech-audit false-positive: <reason>`',
        canUseSuggestionBlocks: false,
      },
      canPostPositionedComments: true,
      summaryStyle: 'perIssue',
      changeRequestLabel: 'PR',
      summaryTarget: 'PR summary comment',
      publish: (comments) =>
        publishSequentially(comments, {
          postInline: async (issue, body) => {
            await createBitbucketComment(
              repoContext.workspace,
              repoContext.repoSlug,
              prId,
              token,
              body,
              { path: issue.filePath, line: issue.line },
            );
          },
          // Bitbucket has no "attached to a file but unpositioned" comment concept that is
          // reliably distinct from a general comment, so file-level issues — like GitLab's
          // equivalent placement — are posted as general (unpositioned) PR comments.
          postFileLevel: (_issue, body) => postGeneralComment(body),
          postGeneral: postGeneralComment,
        }),
    };
  },
});

export async function collectFalsePositiveMarks(
  workspace: string,
  repoSlug: string,
  pullRequestNumber: string,
  token: BitbucketResolvedToken,
): Promise<ReadonlyArray<FalsePositiveMark>> {
  try {
    const comments = await fetchBitbucketPrComments(
      workspace,
      repoSlug,
      Number(pullRequestNumber),
      token,
    );
    return findFalsePositiveMarksFromComments(comments);
  } catch {
    return [];
  }
}
