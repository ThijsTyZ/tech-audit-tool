import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/** A real git repository in a temporary directory, for tests that need actual history. */
export interface TemporaryGitRepository {
  readonly directory: string;
  /** `file://` URL of the repository; unlike a plain path it honours `--depth` when cloned. */
  readonly url: string;
  readonly git: (...gitArguments: ReadonlyArray<string>) => string;
  /** Writes `content` to `relativePath` and commits it with `message`. */
  readonly commitFile: (relativePath: string, content: string, message: string) => void;
  readonly remove: () => void;
}

/** Identity and settings that keep commits independent of the machine's git configuration. */
const isolatedGitConfiguration: ReadonlyArray<string> = [
  '-c',
  'user.name=Tech Audit Test',
  '-c',
  'user.email=test@example.com',
  '-c',
  'commit.gpgsign=false',
  '-c',
  'core.hooksPath=/dev/null',
];

export function createTemporaryGitRepository(initialBranch = 'main'): TemporaryGitRepository {
  const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'tech-audit-test-')));

  const git = (...gitArguments: ReadonlyArray<string>): string =>
    execFileSync('git', [...isolatedGitConfiguration, ...gitArguments], {
      cwd: directory,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

  git('init', '--quiet', `--initial-branch=${initialBranch}`);

  return {
    directory,
    url: pathToFileURL(directory).href,
    git,
    commitFile(relativePath: string, content: string, message: string): void {
      const filePath = path.join(directory, relativePath);
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, content);
      git('add', '--', relativePath);
      git('commit', '--quiet', '-m', message);
    },
    remove(): void {
      fs.rmSync(directory, { recursive: true, force: true });
    },
  };
}
