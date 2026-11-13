import { type AuditContext, type CommandResult } from '../types';

/** What a faked command does: its stdout, or any part of a {@link CommandResult}. */
export type FakeCommandOutcome = string | Partial<CommandResult>;

/** Decides the outcome of a command; undefined means it succeeds without output. */
export type FakeCommandHandler = (
  command: string,
  commandArguments: ReadonlyArray<string>,
) => FakeCommandOutcome | Promise<FakeCommandOutcome | undefined> | undefined;

export interface FakeAuditContextOptions {
  readonly projectRoot?: string;
  /** Project files; defaults to the keys of `fileContents`. */
  readonly files?: ReadonlyArray<string>;
  /** Content per path. A path listed here (or in `files`) exists. */
  readonly fileContents?: Readonly<Record<string, string>>;
  /**
   * Outcome per command line (`'npm audit --json'`), or a handler. Commands that are not
   * listed succeed without output.
   */
  readonly commands?: Readonly<Record<string, FakeCommandOutcome>> | FakeCommandHandler;
  /** Anything else the test needs on the context (AI service, PR mode, diff, ...). */
  readonly overrides?: Partial<AuditContext>;
}

/** A command that ran and exited with `exitCode`, like a tool that reports findings. */
export function exited(exitCode: number, stdout = '', stderr = ''): CommandResult {
  return { stdout, stderr, exitCode };
}

/** A command that did not run to completion, like a missing binary or a timeout. */
export function failedToRun(failure: string): CommandResult {
  return { stdout: '', stderr: '', exitCode: undefined, failure };
}

function toCommandResult(outcome: FakeCommandOutcome | undefined): CommandResult {
  if (outcome === undefined) return exited(0);
  if (typeof outcome === 'string') return exited(0, outcome);
  const hasFailed = outcome.failure !== undefined;
  return {
    stdout: outcome.stdout ?? '',
    stderr: outcome.stderr ?? '',
    exitCode: hasFailed ? undefined : (outcome.exitCode ?? 0),
    ...(outcome.failure === undefined ? {} : { failure: outcome.failure }),
  };
}

/**
 * An `AuditContext` for aspect tests whose command methods follow the contract of the real
 * `FileSystemAuditContext`: none of them ever rejects. `execCommand` and
 * `execCommandWithArgs` resolve with stdout whether the command succeeded or not, and only
 * `runCommand` tells how it ended. A test double that throws instead hides aspects that
 * wait for an error that never comes in production.
 */
export function createFakeAuditContext(options: FakeAuditContextOptions = {}): AuditContext {
  const fileContents = options.fileContents ?? {};
  const files = [...(options.files ?? Object.keys(fileContents))];
  const { commands } = options;

  const runCommand = async (
    command: string,
    commandArguments: ReadonlyArray<string>,
  ): Promise<CommandResult> => {
    if (commands === undefined) return exited(0);
    const outcome =
      typeof commands === 'function'
        ? await commands(command, commandArguments)
        : commands[[command, ...commandArguments].join(' ')];
    return toCommandResult(outcome);
  };

  const context: Partial<AuditContext> = {
    projectRoot: options.projectRoot ?? '/test',
    files,
    config: {},
    isPullRequestMode: false,
    getChangedFiles: () => Promise.resolve([]),
    getDiff: () => Promise.resolve(''),
    getPullRequestCommits: () => Promise.resolve([]),
    readFile: (filePath) => Promise.resolve(fileContents[filePath] ?? ''),
    fileExists: (filePath) => Promise.resolve(filePath in fileContents || files.includes(filePath)),
    getFileSize: (filePath) => Promise.resolve((fileContents[filePath] ?? '').length),
    runCommand,
    execCommand: async (command) => {
      const [binary = '', ...commandArguments] = command.split(/\s+/u).filter(Boolean);
      const result = await runCommand(binary, commandArguments);
      return result.stdout;
    },
    execCommandWithArgs: async (command, commandArguments) => {
      const result = await runCommand(command, commandArguments);
      return result.stdout;
    },
    ...options.overrides,
  };
  return context as AuditContext;
}
