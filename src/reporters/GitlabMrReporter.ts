import {
  createGitlabMrDiscussion,
  detectGitlabRepoFromGitRemote,
  fetchGitlabMrBranchesWithGlabCli,
  fetchGitlabMrChanges,
  fetchGitlabMrDiscussions,
  fetchGitlabMergeRequestInfo,
  type GitlabDiscussion,
  type GitlabDiscussionPosition,
  type GitlabRepoContext,
  type GitlabResolvedToken,
} from '../utils/gitlabApi';
import {
  createPrReporter,
  extractIssueMarkers,
  type FalsePositiveMark,
  formatReportCommentBody,
  type InlineableIssue,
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

interface GitlabDiffRefs {
  readonly baseSha: string;
  readonly startSha: string;
  readonly headSha: string;
}

function buildGitlabPermalink(
  repoContext: GitlabRepoContext,
  commitSha: string,
  filePath: string,
  line?: number,
): string {
  const lineFragment = line === undefined ? '' : `#L${String(line)}`;
  return `${repoContext.host}/${repoContext.projectPath}/-/blob/${commitSha}/${filePath}${lineFragment}`;
}

async function getDiffLines(
  projectRoot: string | undefined,
  repoContext: GitlabRepoContext,
  mrIid: number,
  token: GitlabResolvedToken,
  baseBranch: string | undefined,
  headSha: string | undefined,
): Promise<{
  readonly diffLines: ReadonlyMap<string, ReadonlySet<number>>;
  readonly diffRefs?: GitlabDiffRefs;
}> {
  const remote = await fetchGitlabMrChanges(
    repoContext.host,
    repoContext.projectPath,
    mrIid,
    token,
  );
  if (remote.diffLines.size > 0) {
    return remote;
  }

  // Fallback: local git diff, if a checkout is present
  const localDiffLines = await fetchLocalDiffLines(projectRoot, baseBranch, headSha);
  return { diffLines: localDiffLines ?? new Map() };
}

export function extractExistingMarkers(
  discussions: ReadonlyArray<GitlabDiscussion>,
): ReadonlySet<string> {
  return extractIssueMarkers(
    discussions.flatMap((discussion) =>
      (discussion.notes ?? []).flatMap((note) => (note.body ? [note.body] : [])),
    ),
  );
}

export function findFalsePositiveMarksFromDiscussions(
  discussions: ReadonlyArray<GitlabDiscussion>,
): ReadonlyArray<FalsePositiveMark> {
  const marks: Array<FalsePositiveMark> = [];

  for (const discussion of discussions) {
    const notes = discussion.notes ?? [];
    if (notes.length < 2) continue;

    const [rootNote, ...replies] = notes;
    if (!rootNote?.body) continue;

    const fingerprint = matchFalsePositiveFingerprint(rootNote.body);
    if (!fingerprint) continue;

    for (const reply of replies) {
      if (!reply.body || reply.system) continue;
      const reason = matchFalsePositiveReason(reply.body);
      if (reason !== undefined) {
        marks.push({
          fingerprint,
          reason,
          markedBy: reply.author?.name ?? reply.author?.username ?? 'GitLab User',
        });
      }
    }
  }

  return marks;
}

export const gitlabMrReporter: PrReporter<GitlabResolvedToken> = createPrReporter({
  getPullRequestUrl(mergeRequestNumber: string, projectRoot?: string): Promise<string> {
    const repoContext = detectGitlabRepoFromGitRemote(projectRoot);
    return Promise.resolve(
      `${repoContext.host}/${repoContext.projectPath}/-/merge_requests/${mergeRequestNumber}`,
    );
  },

  async postReport(markdownReport, projectName, token, mergeRequestNumber, projectRoot) {
    const repoContext = detectGitlabRepoFromGitRemote(projectRoot);
    await createGitlabMrDiscussion(
      repoContext.host,
      repoContext.projectPath,
      Number(mergeRequestNumber),
      token,
      formatReportCommentBody(projectName, markdownReport),
    );
  },

  async createAdapter(token, mergeRequestNumber, projectRoot) {
    const repoContext = detectGitlabRepoFromGitRemote(projectRoot);
    const mrIid = Number(mergeRequestNumber);

    let commitSha = '';
    let baseBranch: string | undefined;
    try {
      const mrInfo = await fetchGitlabMergeRequestInfo(
        repoContext.host,
        repoContext.projectPath,
        mrIid,
        token,
      );
      commitSha = mrInfo.headSha;
      baseBranch = mrInfo.baseBranch;
    } catch {
      // Fallback: try glab CLI if local
      if (projectRoot) {
        const branches = fetchGitlabMrBranchesWithGlabCli(mrIid, projectRoot);
        if (branches) {
          baseBranch = branches.baseBranch;
          commitSha = await resolveLocalHeadSha(projectRoot);
        }
      }
    }

    // Discussions must fetch successfully: swallowing a transient error or missing
    // read permission here would make dedup see no existing markers and repost every
    // issue on the next run, so a failure here aborts the whole posting operation
    // instead (callers already wrap createInlinePoster in a try/catch).
    const [{ diffLines, diffRefs }, existingDiscussions] = await Promise.all([
      getDiffLines(projectRoot, repoContext, mrIid, token, baseBranch, commitSha),
      fetchGitlabMrDiscussions(repoContext.host, repoContext.projectPath, mrIid, token),
    ]);

    function buildPosition(issue: InlineableIssue): GitlabDiscussionPosition {
      // Only called for issues placed 'inline', which the poster only allows when diffRefs
      // is defined.
      if (!diffRefs) {
        throw new Error('buildPosition called without diff refs');
      }
      return {
        base_sha: diffRefs.baseSha,
        start_sha: diffRefs.startSha,
        head_sha: diffRefs.headSha,
        position_type: 'text',
        new_path: issue.filePath,
        new_line: issue.line,
      };
    }

    async function postDiscussion(
      body: string,
      position?: GitlabDiscussionPosition,
    ): Promise<void> {
      await createGitlabMrDiscussion(
        repoContext.host,
        repoContext.projectPath,
        mrIid,
        token,
        body,
        position,
      );
    }

    return {
      diffLines,
      existingMarkers: extractExistingMarkers(existingDiscussions),
      format: {
        buildPermalink: (filePath: string, line?: number): string =>
          buildGitlabPermalink(repoContext, commitSha, filePath, line),
        falsePositiveHint: 'reply `/tech-audit false-positive: <reason>`',
        canUseSuggestionBlocks: false,
      },
      // Positioned (inline) discussions require diff refs; without them, fall back to a
      // general file-level comment even when the issue's line is in the diff.
      canPostPositionedComments: diffRefs !== undefined,
      summaryStyle: 'perIssue',
      changeRequestLabel: 'MR',
      summaryTarget: 'MR summary discussion',
      publish: (comments) =>
        publishSequentially(comments, {
          postInline: (issue, body) => postDiscussion(body, buildPosition(issue)),
          // GitLab file-level issues are posted as general (unpositioned) discussions.
          postFileLevel: (_issue, body) => postDiscussion(body),
          postGeneral: (body) => postDiscussion(body),
        }),
    };
  },
});

export async function collectFalsePositiveMarks(
  host: string,
  projectPath: string,
  mergeRequestNumber: string,
  token: GitlabResolvedToken,
): Promise<ReadonlyArray<FalsePositiveMark>> {
  try {
    const discussions = await fetchGitlabMrDiscussions(
      host,
      projectPath,
      Number(mergeRequestNumber),
      token,
    );
    return findFalsePositiveMarksFromDiscussions(discussions);
  } catch {
    return [];
  }
}
