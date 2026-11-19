import { exec, execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { type AiService } from '../services/AiService';
import {
  type AuditConfig,
  type AuditContext,
  type CommandResult,
  type ProjectGraph,
  type PullRequestDiffBase,
} from '../types';
import { createProjectCommandEnvironment } from '../utils/projectCommandEnvironment';
import { buildProjectGraph } from '../utils/projectGraph';
import { toWindowsShellInvocation } from '../utils/windowsCommand';

/**
 * Buffer cap for child-process stdout. Node's default is ~1MB, which a large
 * `git diff` (long-lived branch, generated files, lockfiles) overflows with
 * `ERR_CHILD_PROCESS_STDIO_MAXBUFFER`, silently failing the whole diff-driven
 * aspect. 100MB comfortably covers even very large PR diffs.
 */
const childProcessMaxBuffer = 100 * 1024 * 1024;

/** A full object name as printed by `git merge-base` / `git rev-parse` (SHA-1 or SHA-256). */
const commitHashPattern = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/u;

/**
 * An absolute path to an executable (such as `process.execPath`) starts without a shell, also on
 * Windows; only the `.cmd` shims found on the PATH need one.
 */
function isDirectlyExecutable(command: string): boolean {
  return path.isAbsolute(command) && command.toLowerCase().endsWith('.exe');
}

/** Runs git in `directory` and returns its stdout. */
export async function execGit(
  directory: string,
  gitArguments: ReadonlyArray<string>,
): Promise<string> {
  const execFileAsync = promisify(execFile);
  const { stdout } = await execFileAsync('git', [...gitArguments], {
    cwd: directory,
    maxBuffer: childProcessMaxBuffer,
  });
  return stdout;
}

/** Runs git with the given arguments and returns its stdout. */
export type GitRunner = (gitArguments: Array<string>) => Promise<string>;

async function resolveCommit(
  runGit: GitRunner,
  gitArguments: Array<string>,
): Promise<string | undefined> {
  try {
    const output = await runGit(gitArguments);
    const commit = output.trim();
    return commitHashPattern.test(commit) ? commit : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The commit a PR's head is compared against: the merge-base of base and head, or the tip of
 * the base when no merge-base is found (shallow clone, unrelated histories). `commit` is
 * undefined when the base ref does not resolve at all.
 */
export async function resolvePullRequestDiffBase(
  runGit: GitRunner,
  baseRef: string,
  headRef: string,
): Promise<PullRequestDiffBase> {
  const mergeBase = await resolveCommit(runGit, ['merge-base', baseRef, headRef]);
  if (mergeBase !== undefined) {
    return { baseRef, headRef, commit: mergeBase, isMergeBase: true };
  }

  // No common ancestor in the available history (shallow clone, unrelated histories) or
  // an unknown ref: fall back to the tip of the base, and say so in the report.
  const baseTip = await resolveCommit(runGit, ['rev-parse', '--verify', `${baseRef}^{commit}`]);
  return {
    baseRef,
    headRef,
    isMergeBase: false,
    ...(baseTip === undefined ? {} : { commit: baseTip }),
  };
}

export class FileSystemAuditContext implements AuditContext {
  public pullRequestTitle?: string;
  public pullRequestDescription?: string;

  private changedFilesCache: ReadonlyArray<string> | null = null;
  private commitsCache: ReadonlyArray<string> | null = null;
  private readonly diffCache = new Map<string, string>();
  private projectGraphPromise: Promise<ProjectGraph> | null = null;
  private diffBasePromise: Promise<PullRequestDiffBase> | null = null;

  public constructor(
    public projectRoot: string,
    public files: Array<string>,
    public workspacePaths?: Array<string>,
    public aiService?: AiService,
    public monorepoRoot?: string,
    public config: AuditConfig = {},
    public pullRequestBase?: string,
    public pullRequestHead = 'HEAD',
    /**
     * Treats staged (git-index) changes as the "changed set", for the local
     * pre-commit fast mode. Takes precedence over `pullRequestBase`/`pullRequestHead`.
     */
    public useStagedChanges = false,
  ) {}

  public get isPullRequestMode(): boolean {
    return this.useStagedChanges || Boolean(this.pullRequestBase);
  }

  public async getChangedFiles(): Promise<ReadonlyArray<string>> {
    if (this.useStagedChanges) {
      return this.resolveChangedFiles(['diff', '--cached', '--name-only', '--diff-filter=ACMR']);
    }

    if (!this.isPullRequestMode || !this.pullRequestBase) {
      return [];
    }

    const diffStart = await this.resolveDiffStart(this.pullRequestBase);
    return this.resolveChangedFiles(['diff', '--name-only', diffStart, this.pullRequestHead]);
  }

  public async getDiff(filePath?: string): Promise<string> {
    if (this.useStagedChanges) {
      return this.resolveDiff(filePath, ['diff', '--cached']);
    }

    if (!this.isPullRequestMode || !this.pullRequestBase) {
      return '';
    }

    const diffStart = await this.resolveDiffStart(this.pullRequestBase);
    return this.resolveDiff(filePath, ['diff', diffStart, this.pullRequestHead]);
  }

  public async getPullRequestDiffBase(): Promise<PullRequestDiffBase | undefined> {
    if (this.useStagedChanges || !this.pullRequestBase) {
      return undefined;
    }

    this.diffBasePromise ??= resolvePullRequestDiffBase(
      async (gitArguments) => this.execGitCommand(gitArguments),
      this.pullRequestBase,
      this.pullRequestHead,
    );
    return this.diffBasePromise;
  }

  public async getPullRequestCommits(): Promise<ReadonlyArray<string>> {
    if (!this.isPullRequestMode || !this.pullRequestBase) {
      return [];
    }

    if (this.commitsCache !== null) {
      return this.commitsCache;
    }

    try {
      // The two-dot range lists the commits reachable from head but not from
      // base — i.e. exactly what this PR adds.
      const output = await this.execGitCommand([
        'log',
        '--pretty=format:%s',
        `${this.pullRequestBase}..${this.pullRequestHead}`,
      ]);
      this.commitsCache = output
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0);
      return this.commitsCache;
    } catch (error) {
      console.error('Failed to get commit messages from git:', error);
      return [];
    }
  }

  public async readFile(filePath: string): Promise<string> {
    if (this.useStagedChanges) {
      // Read the staged blob (git index), not the working tree: a partially
      // staged file's on-disk content can differ from what will actually be
      // committed, which would let staged problems go undetected or unstaged
      // ones block the commit.
      const relativePath = path.isAbsolute(filePath)
        ? path.relative(this.projectRoot, filePath)
        : filePath;
      return this.execGitCommand(['show', `:${relativePath}`]);
    }

    const fullPath = path.resolve(this.projectRoot, filePath);
    return fs.readFile(fullPath, 'utf8');
  }

  public async getFileSize(filePath: string): Promise<number> {
    const fullPath = path.resolve(this.projectRoot, filePath);
    const stats = await fs.stat(fullPath);
    return stats.size;
  }

  public async fileExists(filePath: string): Promise<boolean> {
    const fullPath = path.resolve(this.projectRoot, filePath);
    try {
      await fs.access(fullPath);
      return true;
    } catch {
      return false;
    }
  }

  public async execCommand(command: string): Promise<string> {
    const execAsync = promisify(exec);
    const timeout = this.config.aspectTimeoutMs;

    try {
      const { stdout } = await execAsync(command, {
        cwd: this.projectRoot,
        timeout,
        maxBuffer: childProcessMaxBuffer,
        env: createProjectCommandEnvironment(),
      });
      return stdout;
    } catch (error: unknown) {
      // If the command fails (e.g. tsc finds errors), it throws.
      // We still want the output (stdout) if available, or the error message.
      const caughtError = error as { stdout?: string; message?: string };
      return caughtError.stdout ?? caughtError.message ?? '';
    }
  }

  public async execCommandWithArgs(
    command: string,
    commandArguments: ReadonlyArray<string>,
  ): Promise<string> {
    try {
      const execFileAsync = promisify(execFile);
      const timeout = this.config.aspectTimeoutMs;
      const { stdout } = await execFileAsync(command, commandArguments, {
        cwd: this.projectRoot,
        timeout,
        maxBuffer: childProcessMaxBuffer,
        env: createProjectCommandEnvironment(),
      });
      return stdout;
    } catch (error: unknown) {
      const caughtError = error as { stdout?: string; message?: string };
      return caughtError.stdout ?? caughtError.message ?? '';
    }
  }

  public async runCommand(
    command: string,
    commandArguments: ReadonlyArray<string>,
  ): Promise<CommandResult> {
    const execFileAsync = promisify(execFile);
    const options = {
      cwd: this.projectRoot,
      timeout: this.config.aspectTimeoutMs,
      maxBuffer: childProcessMaxBuffer,
      env: createProjectCommandEnvironment(),
    };
    try {
      if (process.platform === 'win32' && !isDirectlyExecutable(command)) {
        // Windows starts the npm.cmd / npx.cmd shims only through a shell. A command that
        // does not exist then ends as a non-zero exit of that shell, not as a failure.
        const invocation = toWindowsShellInvocation(
          command,
          commandArguments,
          process.env['ComSpec'],
        );
        const { stdout, stderr } = await execFileAsync(
          invocation.file,
          invocation.commandArguments,
          { ...options, windowsVerbatimArguments: true },
        );
        return { stdout, stderr, exitCode: 0 };
      }
      const { stdout, stderr } = await execFileAsync(command, commandArguments, options);
      return { stdout, stderr, exitCode: 0 };
    } catch (error: unknown) {
      const caughtError = error as {
        readonly stdout?: string;
        readonly stderr?: string;
        readonly code?: number | string | null;
        readonly message?: string;
      };
      const stdout = caughtError.stdout ?? '';
      const stderr = caughtError.stderr ?? '';
      // A numeric code is the exit code of a process that ran. Anything else means that it
      // did not exit by itself: a missing binary, a timeout, a kill signal, too much output.
      if (typeof caughtError.code === 'number') {
        return { stdout, stderr, exitCode: caughtError.code };
      }
      return {
        stdout,
        stderr,
        exitCode: undefined,
        failure: caughtError.message ?? `Could not run ${command}`,
      };
    }
  }

  public async getProjectGraph(): Promise<ProjectGraph> {
    this.projectGraphPromise ??= buildProjectGraph(this);
    return this.projectGraphPromise;
  }

  private async execGitCommand(gitArguments: Array<string>): Promise<string> {
    return execGit(this.projectRoot, gitArguments);
  }

  /**
   * The commit to diff the head against. A PR changes what it adds on top of the point where
   * it branched off, so that is the merge-base of base and head and not the tip of the base:
   * against the tip, everything that landed on the base since shows up as a reverse change
   * "made by" the PR. Equivalent to the three-dot `git diff base...head`.
   */
  private async resolveDiffStart(baseRef: string): Promise<string> {
    const diffBase = await this.getPullRequestDiffBase();
    return diffBase?.commit ?? baseRef;
  }

  private async resolveChangedFiles(gitArguments: Array<string>): Promise<ReadonlyArray<string>> {
    if (this.changedFilesCache !== null) {
      return this.changedFilesCache;
    }

    try {
      const output = await this.execGitCommand(gitArguments);
      this.changedFilesCache = output
        .split('\n')
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
        // Make paths absolute relative to monorepo root or project root
        // Note: git diff outputs paths relative to the git root.
        .map((file) => path.resolve(this.monorepoRoot ?? this.projectRoot, file))
        // Filter to only include files that are actually in this project's scope
        .filter((file) => {
          const relativeToProject = path.relative(this.projectRoot, file);
          const isWithinProjectRoot =
            relativeToProject === '' ||
            (!relativeToProject.startsWith('..') && !path.isAbsolute(relativeToProject));
          return isWithinProjectRoot;
        });
      return this.changedFilesCache;
    } catch (error) {
      console.error('Failed to get changed files from git:', error);
      return [];
    }
  }

  private async resolveDiff(
    filePath: string | undefined,
    baseGitArguments: ReadonlyArray<string>,
  ): Promise<string> {
    const cacheKey = filePath ?? '';
    const cached = this.diffCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }

    try {
      const gitArguments = [...baseGitArguments];
      if (filePath) {
        const normalizedPath = path.isAbsolute(filePath)
          ? path.relative(this.projectRoot, filePath)
          : filePath;
        gitArguments.push('--', normalizedPath);
      }
      const result = await this.execGitCommand(gitArguments);
      this.diffCache.set(cacheKey, result);
      return result;
    } catch (error) {
      console.error('Failed to get diff from git:', error);
      return '';
    }
  }
}
