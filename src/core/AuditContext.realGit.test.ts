import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileSystemAuditContext } from './AuditContext';
import {
  createTemporaryGitRepository,
  type TemporaryGitRepository,
} from '../testUtils/temporaryGitRepository';

function createContext(
  repository: TemporaryGitRepository,
  base: string,
  head = 'feature',
): FileSystemAuditContext {
  return new FileSystemAuditContext(
    repository.directory,
    [],
    undefined,
    undefined,
    undefined,
    {},
    base,
    head,
  );
}

describe('FileSystemAuditContext against a real git repository', { timeout: 30_000 }, () => {
  let repository: TemporaryGitRepository;

  beforeEach(() => {
    repository = createTemporaryGitRepository();
    repository.commitFile('shared.ts', 'export const shared = 1;\n', 'chore: initial commit');

    repository.git('checkout', '--quiet', '-b', 'feature');
    repository.commitFile('feature.ts', 'export const feature = 1;\n', 'feat: add feature');
    repository.commitFile('feature.ts', 'export const feature = 2;\n', 'fix: correct feature');

    // The base moves on after the PR branched off.
    repository.git('checkout', '--quiet', 'main');
    repository.commitFile('shared.ts', 'export const shared = 2;\n', 'feat: change shared');
    repository.commitFile('base-only.ts', 'export const baseOnly = 1;\n', 'feat: add base file');
    repository.git('checkout', '--quiet', 'feature');
  });

  afterEach(() => {
    repository.remove();
  });

  it('reports only the files the PR itself changed when the base has advanced', async () => {
    const context = createContext(repository, 'main');

    const changedFiles = await context.getChangedFiles();

    expect(changedFiles).toEqual([path.join(repository.directory, 'feature.ts')]);
  });

  it('returns a diff with only the changes of the PR when the base has advanced', async () => {
    const context = createContext(repository, 'main');

    const diff = await context.getDiff();

    expect(diff).toContain('+export const feature = 2;');
    expect(diff).not.toContain('shared');
    expect(diff).not.toContain('base-only.ts');
  });

  it('lists every commit of the PR and none of the base', async () => {
    const context = createContext(repository, 'main');

    const commits = await context.getPullRequestCommits();

    expect(commits).toEqual(['fix: correct feature', 'feat: add feature']);
  });

  it('exposes the merge-base as the commit the diff was computed against', async () => {
    const context = createContext(repository, 'main');
    const mergeBase = repository.git('merge-base', 'main', 'feature').trim();

    const diffBase = await context.getPullRequestDiffBase();

    expect(diffBase).toEqual({
      baseRef: 'main',
      headRef: 'feature',
      commit: mergeBase,
      isMergeBase: true,
    });
    expect(mergeBase).not.toBe(repository.git('rev-parse', 'main').trim());
  });

  it('falls back to the tip of the base when the histories are unrelated', async () => {
    repository.git('checkout', '--quiet', '--orphan', 'unrelated');
    repository.commitFile('other.ts', 'export const other = 1;\n', 'feat: unrelated root');
    const context = createContext(repository, 'main', 'unrelated');

    const diffBase = await context.getPullRequestDiffBase();
    const changedFiles = await context.getChangedFiles();

    expect(diffBase).toEqual({
      baseRef: 'main',
      headRef: 'unrelated',
      commit: repository.git('rev-parse', 'main').trim(),
      isMergeBase: false,
    });
    expect(changedFiles).toContain(path.join(repository.directory, 'other.ts'));
  });

  it('reports an unresolvable base without a commit', async () => {
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {
      // The failing diff is logged; keep the test output clean.
    });
    const context = createContext(repository, 'does-not-exist');

    const diffBase = await context.getPullRequestDiffBase();
    const changedFiles = await context.getChangedFiles();

    expect(diffBase).toEqual({
      baseRef: 'does-not-exist',
      headRef: 'feature',
      isMergeBase: false,
    });
    expect(changedFiles).toEqual([]);
    consoleErrorSpy.mockRestore();
  });

  it('has no diff base for staged changes', async () => {
    const context = new FileSystemAuditContext(
      repository.directory,
      [],
      undefined,
      undefined,
      undefined,
      {},
      undefined,
      'HEAD',
      true,
    );

    await expect(context.getPullRequestDiffBase()).resolves.toBeUndefined();
  });
});
