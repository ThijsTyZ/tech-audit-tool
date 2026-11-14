import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import {
  cloneForPullRequestReview,
  type CloneResult,
  type GenericPullRequestInfo,
} from './repoCloner';
import { FileSystemAuditContext } from '../core/AuditContext';
import {
  createTemporaryGitRepository,
  type TemporaryGitRepository,
} from '../testUtils/temporaryGitRepository';

const pullRequestCommitCount = 4;
/** More than the initial fetch depth of the clone, so the merge-base needs deepening. */
const baseCommitsAfterBranching = 60;
/** These tests spawn well over a hundred git processes; the default 5s is too tight in CI. */
const realGitTimeoutMs = 60_000;

function addPullRequestCommits(repository: TemporaryGitRepository): void {
  for (let index = 1; index <= pullRequestCommitCount; index++) {
    repository.commitFile(
      `feature-${index.toString()}.ts`,
      `export const feature = ${index.toString()};\n`,
      `feat: pull request commit ${index.toString()}`,
    );
  }
}

function advanceBase(repository: TemporaryGitRepository): void {
  for (let index = 1; index <= baseCommitsAfterBranching; index++) {
    repository.git(
      'commit',
      '--quiet',
      '--allow-empty',
      '-m',
      `chore: base commit ${index.toString()}`,
    );
  }
}

function createContext(clone: CloneResult): FileSystemAuditContext {
  return new FileSystemAuditContext(
    clone.cloneDirectory,
    [],
    undefined,
    undefined,
    undefined,
    {},
    clone.baseBranchRef,
  );
}

describe(
  'cloneForPullRequestReview against real git repositories',
  { timeout: realGitTimeoutMs },
  () => {
    const repositories: Array<TemporaryGitRepository> = [];
    const clones: Array<CloneResult> = [];

    function createRepository(): TemporaryGitRepository {
      const repository = createTemporaryGitRepository();
      repositories.push(repository);
      return repository;
    }

    async function clonePullRequest(prInfo: GenericPullRequestInfo): Promise<CloneResult> {
      const clone = await cloneForPullRequestReview(prInfo, 'unused-token');
      clones.push(clone);
      return clone;
    }

    afterEach(async () => {
      await Promise.all(clones.splice(0).map(async (clone) => clone.cleanup()));
      for (const repository of repositories.splice(0)) {
        repository.remove();
      }
    });

    it('yields every commit and only the own changes of a PR whose base moved far ahead', async () => {
      const origin = createRepository();
      origin.commitFile('base.ts', 'export const base = 0;\n', 'chore: initial commit');
      origin.git('checkout', '--quiet', '-b', 'feature');
      addPullRequestCommits(origin);
      origin.git('checkout', '--quiet', 'main');
      advanceBase(origin);

      const clone = await clonePullRequest({
        number: 1,
        title: 'Feature',
        baseBranch: 'main',
        headBranch: 'feature',
        cloneUrl: origin.url,
        isFromFork: false,
      });
      const context = createContext(clone);

      const commits = await context.getPullRequestCommits();
      const changedFiles = await context.getChangedFiles();
      const diffBase = await context.getPullRequestDiffBase();

      expect(commits).toHaveLength(pullRequestCommitCount);
      expect(commits[0]).toBe(`feat: pull request commit ${pullRequestCommitCount.toString()}`);
      expect(
        changedFiles
          .map((file) => path.basename(file))
          .toSorted((left, right) => left.localeCompare(right)),
      ).toEqual(['feature-1.ts', 'feature-2.ts', 'feature-3.ts', 'feature-4.ts']);
      expect(diffBase).toEqual({
        baseRef: 'origin/main',
        headRef: 'HEAD',
        commit: origin.git('merge-base', 'main', 'feature').trim(),
        isMergeBase: true,
      });
    });

    it('yields every commit of a long-lived PR that merged its base', async () => {
      const featureCommitCount = 150;
      const origin = createRepository();
      origin.commitFile('base.ts', 'export const base = 0;\n', 'chore: initial commit');
      origin.git('checkout', '--quiet', '-b', 'feature');
      for (let index = 1; index <= featureCommitCount; index++) {
        origin.git(
          'commit',
          '--quiet',
          '--allow-empty',
          '-m',
          `feat: feature commit ${index.toString()}`,
        );
      }
      origin.git('checkout', '--quiet', 'main');
      origin.commitFile('base.ts', 'export const base = 1;\n', 'chore: base moves on');
      origin.git('checkout', '--quiet', 'feature');
      // The base tip is now a parent of the head, so a merge-base shows up long before the
      // older commits of the PR are fetched.
      origin.git('merge', '--quiet', '--no-ff', '-m', 'chore: merge main into feature', 'main');

      const clone = await clonePullRequest({
        number: 4,
        title: 'Long-lived feature',
        baseBranch: 'main',
        headBranch: 'feature',
        cloneUrl: origin.url,
        isFromFork: false,
      });

      const commits = await createContext(clone).getPullRequestCommits();

      expect(commits).toHaveLength(featureCommitCount + 1);
      expect(commits).toContain('feat: feature commit 1');
    });

    it('finds the merge-base of a PR from a fork', async () => {
      const origin = createRepository();
      origin.commitFile('base.ts', 'export const base = 0;\n', 'chore: initial commit');

      const fork = createRepository();
      fork.git('pull', '--quiet', origin.url, 'main');
      fork.git('checkout', '--quiet', '-b', 'feature');
      addPullRequestCommits(fork);
      advanceBase(origin);

      const clone = await clonePullRequest({
        number: 2,
        title: 'Feature from a fork',
        baseBranch: 'main',
        headBranch: 'feature',
        cloneUrl: origin.url,
        isFromFork: true,
        forkCloneUrl: fork.url,
      });
      const context = createContext(clone);

      const commits = await context.getPullRequestCommits();
      const diffBase = await context.getPullRequestDiffBase();

      expect(commits).toHaveLength(pullRequestCommitCount);
      expect(diffBase?.isMergeBase).toBe(true);
      expect(diffBase?.commit).toBe(fork.git('merge-base', 'main', 'feature').trim());
    });

    it('still returns a clone when the branches share no history', async () => {
      const origin = createRepository();
      origin.commitFile('base.ts', 'export const base = 0;\n', 'chore: initial commit');
      origin.git('checkout', '--quiet', '--orphan', 'feature');
      origin.commitFile('feature.ts', 'export const feature = 1;\n', 'feat: unrelated root');

      const clone = await clonePullRequest({
        number: 3,
        title: 'Unrelated',
        baseBranch: 'main',
        headBranch: 'feature',
        cloneUrl: origin.url,
        isFromFork: false,
      });
      const diffBase = await createContext(clone).getPullRequestDiffBase();

      expect(diffBase).toEqual({
        baseRef: 'origin/main',
        headRef: 'HEAD',
        commit: origin.git('rev-parse', 'main').trim(),
        isMergeBase: false,
      });
    });
  },
);
