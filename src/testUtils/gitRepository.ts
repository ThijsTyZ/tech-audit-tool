import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

/** A throwaway git repository for tests that need real history. */
export interface TestRepository {
  readonly directory: string;
  /** Runs git in the repository and returns its trimmed stdout. */
  readonly git: (...gitArguments: Array<string>) => Promise<string>;
  /** Writes the files (relative paths) and commits them; returns the commit hash. */
  readonly commit: (files: Readonly<Record<string, string>>, message: string) => Promise<string>;
  readonly remove: () => Promise<void>;
}

export async function createTestRepository(prefix = 'tech-audit-repo-'): Promise<TestRepository> {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  const git = async (...gitArguments: Array<string>): Promise<string> => {
    const { stdout } = await execFileAsync('git', gitArguments, { cwd: directory });
    return stdout.trim();
  };
  await git('init', '--quiet', '--initial-branch=main');
  await git('config', 'user.email', 'test@example.com');
  await git('config', 'user.name', 'Test');
  await git('config', 'commit.gpgsign', 'false');

  const commit = async (
    files: Readonly<Record<string, string>>,
    message: string,
  ): Promise<string> => {
    for (const [file, content] of Object.entries(files)) {
      await fs.mkdir(path.dirname(path.join(directory, file)), { recursive: true });
      await fs.writeFile(path.join(directory, file), content);
    }
    await git('add', '--all');
    await git('commit', '--quiet', '--no-verify', '-m', message);
    return git('rev-parse', 'HEAD');
  };

  return {
    directory,
    git,
    commit,
    remove: async () => fs.rm(directory, { recursive: true, force: true }),
  };
}
