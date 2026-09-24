import { execFileSync } from 'node:child_process';

export interface CommandRunner {
  /** Runs a command, returning trimmed stdout. Throws on a non-zero exit. */
  readonly run: (command: string, commandArguments: ReadonlyArray<string>, cwd: string) => string;
}

export interface OpenFixPullRequestOptions {
  readonly cwd: string;
  readonly changedFiles: ReadonlyArray<string>;
  readonly title: string;
  readonly body: string;
  readonly branchName?: string;
  readonly commitMessage?: string;
  readonly runner?: CommandRunner;
}

export interface OpenFixPullRequestResult {
  readonly branch: string;
  readonly baseBranch: string;
  readonly didCommit: boolean;
  readonly didPush: boolean;
  readonly pullRequestUrl?: string;
  readonly warning?: string;
}

const defaultRunner: CommandRunner = {
  run: (command, commandArguments, cwd): string =>
    execFileSync(command, [...commandArguments], { cwd, encoding: 'utf8' }).trim(),
};

function padNumber(value: number): string {
  return value.toString().padStart(2, '0');
}

function buildBranchName(): string {
  const now = new Date();
  const stamp =
    `${now.getFullYear().toString()}${padNumber(now.getMonth() + 1)}${padNumber(now.getDate())}` +
    `-${padNumber(now.getHours())}${padNumber(now.getMinutes())}${padNumber(now.getSeconds())}`;
  return `tech-audit/fixes-${stamp}`;
}

/**
 * Puts already-applied working-tree fixes onto a fresh branch and opens a GitHub
 * pull request for them via the `gh` CLI.
 *
 * The caller is expected to have applied the fixes first (see `applyFixSuggestions`).
 * Only the files listed in `changedFiles` are staged, so unrelated local changes
 * are left alone. Push and PR creation degrade gracefully: a failure at either
 * step returns a `warning` with the branch left in place rather than throwing.
 */
export function openFixPullRequest(options: OpenFixPullRequestOptions): OpenFixPullRequestResult {
  const { cwd, changedFiles, title, body } = options;
  const runner = options.runner ?? defaultRunner;

  if (changedFiles.length === 0) {
    throw new Error('No changed files to open a fix pull request for.');
  }

  const baseBranch = runner.run('git', ['rev-parse', '--abbrev-ref', 'HEAD'], cwd);
  if (baseBranch === 'HEAD') {
    throw new Error(
      'Cannot open a fix pull request from a detached HEAD; check out a branch first.',
    );
  }

  const branch = options.branchName ?? buildBranchName();
  const commitMessage = options.commitMessage ?? `fix: apply tech-audit auto-fixes\n\n${title}`;

  runner.run('git', ['checkout', '-b', branch], cwd);
  runner.run('git', ['add', '--', ...changedFiles], cwd);
  // Pass the pathspec to `commit` too: without it, any change the user had
  // pre-staged would be swept into the fix commit. With it, only `changedFiles`
  // are committed and unrelated staged changes stay staged but uncommitted.
  runner.run('git', ['commit', '-m', commitMessage, '--', ...changedFiles], cwd);

  try {
    runner.run('git', ['push', '-u', 'origin', branch], cwd);
  } catch (error) {
    return {
      branch,
      baseBranch,
      didCommit: true,
      didPush: false,
      warning: `Failed to push branch "${branch}": ${String(error)}. The commit is available locally.`,
    };
  }

  try {
    const output = runner.run(
      'gh',
      ['pr', 'create', '--base', baseBranch, '--head', branch, '--title', title, '--body', body],
      cwd,
    );
    const urlMatch = /https:\/\/github\.com\/\S+\/pull\/\d+/.exec(output);
    return {
      branch,
      baseBranch,
      didCommit: true,
      didPush: true,
      ...(urlMatch ? { pullRequestUrl: urlMatch[0] } : {}),
    };
  } catch (error) {
    return {
      branch,
      baseBranch,
      didCommit: true,
      didPush: true,
      warning: `Branch "${branch}" was pushed, but "gh pr create" failed: ${String(error)}. Open the pull request manually.`,
    };
  }
}

export interface LinkFixPullRequestOptions {
  readonly cwd: string;
  /** Pull request whose audit produced the fixes. */
  readonly sourcePullRequestNumber: number;
  readonly fixPullRequestUrl: string;
  readonly runner?: CommandRunner;
}

/**
 * Comments on the audited pull request with a link to the fix pull request, so
 * the remediation is visible from where the issues were reported.
 *
 * Returns a warning when the comment could not be posted; a missing link is
 * never a reason to fail a run whose fixes already landed on a branch.
 */
export function linkFixPullRequestToSource(options: LinkFixPullRequestOptions): string | undefined {
  const { cwd, sourcePullRequestNumber, fixPullRequestUrl } = options;
  const runner = options.runner ?? defaultRunner;
  const body = `🤖 tech-audit opened an automated fix pull request for issues found on this PR: ${fixPullRequestUrl}`;

  try {
    runner.run('gh', ['pr', 'comment', sourcePullRequestNumber.toString(), '--body', body], cwd);
    return undefined;
  } catch (error) {
    return (
      `Could not link the fix pull request from #${sourcePullRequestNumber.toString()}: ` +
      `${String(error)}. Link it manually: ${fixPullRequestUrl}`
    );
  }
}
