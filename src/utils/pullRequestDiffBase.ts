import { type PullRequestDiffBase } from '../types';

const shortCommitLength = 10;

export interface PullRequestDiffBaseDescription {
  /** One line saying which commit the PR diff was computed against. */
  readonly summary: string;
  /** Set when the diff could not be taken against the merge-base; explains the consequence. */
  readonly warning?: string;
}

/** Plain-text description of the diff base of a PR review, for the report headers. */
export function describePullRequestDiffBase(
  diffBase: PullRequestDiffBase,
): PullRequestDiffBaseDescription {
  const { baseRef, headRef, commit } = diffBase;

  if (commit === undefined) {
    return {
      summary: `${baseRef} (could not be resolved)`,
      warning: `The base ref ${baseRef} could not be resolved to a commit, so the changes of this PR could not be determined. Check that the ref exists locally (fetch it first).`,
    };
  }

  const shortCommit = commit.slice(0, shortCommitLength);
  if (diffBase.isMergeBase) {
    return { summary: `${shortCommit} (merge-base of ${baseRef} and ${headRef})` };
  }

  return {
    summary: `${shortCommit} (tip of ${baseRef})`,
    warning: `No merge-base of ${baseRef} and ${headRef} was found (shallow clone or unrelated histories), so the diff was taken against the tip of ${baseRef}. Changes that landed on ${baseRef} after this branch was created are counted as changes of this PR. Fetch the full history (for example \`fetch-depth: 0\` in actions/checkout) to fix this.`,
  };
}
