import chalk from 'chalk';

import { type CliOptions } from './options';
import { execGit, resolvePullRequestDiffBase } from '../core/AuditContext';
import {
  createCommitFileReader,
  type ProjectFileReader,
  readFromWorkingTree,
} from '../core/projectFileReader';

/** The options that decide where the gate configuration of a run is read from. */
export type ConfigSourceOptions = Pick<
  CliOptions,
  'configFromHead' | 'pullRequestBase' | 'pullRequestHead'
>;

const readers = new Map<string, Promise<ProjectFileReader>>();

async function resolveReader(
  projectPath: string,
  options: ConfigSourceOptions,
): Promise<ProjectFileReader> {
  const baseRef = options.pullRequestBase;
  if (baseRef === undefined || baseRef === '') return readFromWorkingTree;

  if (options.configFromHead === true) {
    console.log(
      chalk.yellow(
        'Gate configuration (.techauditrc.json, baseline, false positives) is read from the PR head (--config-from-head).',
      ),
    );
    return readFromWorkingTree;
  }

  const headRef = options.pullRequestHead ?? 'HEAD';
  const diffBase = await resolvePullRequestDiffBase(
    async (gitArguments) => execGit(projectPath, gitArguments),
    baseRef,
    headRef,
  );
  if (diffBase.commit === undefined) {
    console.warn(
      chalk.yellow(
        `Warning: base ref ${baseRef} did not resolve, so the gate configuration is read from the PR head. A PR can then change the configuration it is gated with.`,
      ),
    );
    return readFromWorkingTree;
  }

  try {
    const reader = await createCommitFileReader(projectPath, diffBase.commit);
    console.log(
      chalk.blue(
        `Gate configuration (.techauditrc.json, baseline, false positives) is read from the base (${diffBase.commit.slice(0, 7)}), not from the PR. Pass --config-from-head to use the PR's own.`,
      ),
    );
    return reader;
  } catch (error) {
    console.warn(
      chalk.yellow(
        `Warning: could not read files from ${diffBase.commit.slice(0, 7)} (${error instanceof Error ? error.message : String(error)}), so the gate configuration is read from the PR head.`,
      ),
    );
    return readFromWorkingTree;
  }
}

/**
 * How a run reads its gate configuration: `.techauditrc.json` with its `extends` policies, the
 * baseline and the false-positive file. A PR review reads them as they are at the merge-base of
 * base and head, so a PR cannot loosen its own gate; `--config-from-head` opts back into the
 * PR's own files. A full audit reads the working tree. Resolved once per project and refs.
 */
export async function resolveConfigFileReader(
  projectPath: string,
  options: ConfigSourceOptions,
): Promise<ProjectFileReader> {
  const key = JSON.stringify([
    projectPath,
    options.pullRequestBase,
    options.pullRequestHead,
    options.configFromHead,
  ]);
  let reader = readers.get(key);
  if (reader === undefined) {
    reader = resolveReader(projectPath, options);
    readers.set(key, reader);
  }
  return reader;
}
