import { describe, expect, it, vi } from 'vitest';

import {
  type CommandRunner,
  linkFixPullRequestToSource,
  openFixPullRequest,
} from './fixPullRequest';

interface RecordedCall {
  readonly command: string;
  readonly commandArguments: ReadonlyArray<string>;
}

function createRunner(
  handler: (command: string, commandArguments: ReadonlyArray<string>) => string,
): { readonly runner: CommandRunner; readonly calls: ReadonlyArray<RecordedCall> } {
  const calls: Array<RecordedCall> = [];
  const runner: CommandRunner = {
    run: (command, commandArguments): string => {
      calls.push({ command, commandArguments });
      return handler(command, commandArguments);
    },
  };
  return { runner, calls };
}

describe('openFixPullRequest', () => {
  it('creates a branch, commits changed files and opens a PR', () => {
    const { runner, calls } = createRunner((command, commandArguments) => {
      if (command === 'git' && commandArguments[0] === 'rev-parse') return 'main';
      if (command === 'gh') return 'https://github.com/acme/app/pull/42';
      return '';
    });

    const result = openFixPullRequest({
      cwd: '/repo',
      changedFiles: ['src/a.ts', 'src/b.ts'],
      title: 'fix: auto-fixes',
      body: 'body',
      branchName: 'tech-audit/fixes-test',
      runner,
    });

    expect(result.pullRequestUrl).toBe('https://github.com/acme/app/pull/42');
    expect(result.baseBranch).toBe('main');
    expect(result.didPush).toBe(true);
    expect(calls).toContainEqual({
      command: 'git',
      commandArguments: ['checkout', '-b', 'tech-audit/fixes-test'],
    });
    expect(calls).toContainEqual({
      command: 'git',
      commandArguments: ['add', '--', 'src/a.ts', 'src/b.ts'],
    });
    // commit must carry the same pathspec so unrelated pre-staged changes are not swept in
    const commitCall = calls.find((call) => call.commandArguments[0] === 'commit');
    expect(commitCall?.commandArguments.slice(-3)).toEqual(['--', 'src/a.ts', 'src/b.ts']);
  });

  it('throws when there are no changed files', () => {
    const { runner } = createRunner(() => '');
    expect(() =>
      openFixPullRequest({ cwd: '/repo', changedFiles: [], title: 't', body: 'b', runner }),
    ).toThrow(/no changed files/i);
  });

  it('throws on a detached HEAD', () => {
    const { runner } = createRunner(() => 'HEAD');
    expect(() =>
      openFixPullRequest({
        cwd: '/repo',
        changedFiles: ['src/a.ts'],
        title: 't',
        body: 'b',
        runner,
      }),
    ).toThrow(/detached HEAD/i);
  });

  it('returns a warning when the push fails', () => {
    const { runner } = createRunner((command, commandArguments) => {
      if (command === 'git' && commandArguments[0] === 'rev-parse') return 'main';
      if (command === 'git' && commandArguments[0] === 'push') throw new Error('no remote');
      return '';
    });

    const result = openFixPullRequest({
      cwd: '/repo',
      changedFiles: ['src/a.ts'],
      title: 't',
      body: 'b',
      runner,
    });

    expect(result.didPush).toBe(false);
    expect(result.didCommit).toBe(true);
    expect(result.warning).toMatch(/failed to push/i);
  });

  it('returns a warning when gh pr create fails', () => {
    const ghError = vi.fn(() => {
      throw new Error('gh not authenticated');
    });
    const { runner } = createRunner((command, commandArguments) => {
      if (command === 'git' && commandArguments[0] === 'rev-parse') return 'main';
      if (command === 'gh') return ghError();
      return '';
    });

    const result = openFixPullRequest({
      cwd: '/repo',
      changedFiles: ['src/a.ts'],
      title: 't',
      body: 'b',
      runner,
    });

    expect(result.didPush).toBe(true);
    expect(result.pullRequestUrl).toBeUndefined();
    expect(result.warning).toMatch(/gh pr create/i);
  });
});

describe('linkFixPullRequestToSource', () => {
  it('comments the fix pull request URL on the audited pull request', () => {
    const { runner, calls } = createRunner(() => '');

    const warning = linkFixPullRequestToSource({
      cwd: '/repo',
      sourcePullRequestNumber: 7,
      fixPullRequestUrl: 'https://github.com/acme/app/pull/42',
      runner,
    });

    expect(warning).toBeUndefined();
    expect(calls[0]?.command).toBe('gh');
    expect(calls[0]?.commandArguments.slice(0, 3)).toEqual(['pr', 'comment', '7']);
    expect(calls[0]?.commandArguments.at(-1)).toContain('https://github.com/acme/app/pull/42');
  });

  it('returns a warning instead of throwing when the comment fails', () => {
    const { runner } = createRunner(() => {
      throw new Error('gh not authenticated');
    });

    const warning = linkFixPullRequestToSource({
      cwd: '/repo',
      sourcePullRequestNumber: 7,
      fixPullRequestUrl: 'https://github.com/acme/app/pull/42',
      runner,
    });

    expect(warning).toContain('Could not link the fix pull request from #7');
    expect(warning).toContain('https://github.com/acme/app/pull/42');
  });
});
