import { describe, expect, it } from 'vitest';

import { describePullRequestDiffBase } from './pullRequestDiffBase';

const commit = '0123456789abcdef0123456789abcdef01234567';

describe('describePullRequestDiffBase', () => {
  it('names the merge-base commit without a warning', () => {
    const description = describePullRequestDiffBase({
      baseRef: 'origin/main',
      headRef: 'HEAD',
      commit,
      isMergeBase: true,
    });

    expect(description).toEqual({ summary: '0123456789 (merge-base of origin/main and HEAD)' });
  });

  it('warns when the diff was taken against the tip of the base', () => {
    const description = describePullRequestDiffBase({
      baseRef: 'origin/main',
      headRef: 'HEAD',
      commit,
      isMergeBase: false,
    });

    expect(description.summary).toBe('0123456789 (tip of origin/main)');
    expect(description.warning).toContain('No merge-base of origin/main and HEAD was found');
  });

  it('warns when the base ref did not resolve at all', () => {
    const description = describePullRequestDiffBase({
      baseRef: 'origin/missing',
      headRef: 'HEAD',
      isMergeBase: false,
    });

    expect(description.summary).toBe('origin/missing (could not be resolved)');
    expect(description.warning).toContain('could not be resolved to a commit');
  });
});
