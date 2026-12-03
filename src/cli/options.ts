import path from 'node:path';

import { type DiffAwareMode, type Severity } from '../types';

export interface ProjectInfo {
  readonly name: string;
  readonly path: string;
  readonly isRoot: boolean;
  readonly parentName?: string;
}

export interface PackageJson {
  readonly name?: string;
  readonly workspaces?: ReadonlyArray<string> | { readonly packages?: ReadonlyArray<string> };
}

export interface CliOptions {
  anthropicKey?: string;
  openaiKey?: string;
  grokKey?: string;
  geminiKey?: string;
  openAiCompatibleKey?: string;
  azureOpenAiKey?: string;
  provider?: string;
  output?: string;
  report?: string;
  pullRequestBase?: string;
  pullRequestHead?: string;
  githubToken?: string;
  azureToken?: string;
  gitlabToken?: string;
  bitbucketToken?: string;
  pullRequestNumber?: string;
  pullRequestUrl?: string;
  pullRequestTitle?: string;
  pullRequestDescription?: string;
  repo?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --install-deps flag
  installDeps?: boolean;
  /** `--allow-install-scripts`: run lifecycle scripts when installing a cloned PR's dependencies. */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --allow-install-scripts flag
  allowInstallScripts?: boolean;
  /** `--allow-fork-tooling`: run the project's own tools on a fork PR. */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --allow-fork-tooling flag
  allowForkTooling?: boolean;
  /** Set by `review-pr` when the reviewed PR comes from a fork (remote review). */
  isForkPullRequest?: boolean;
  /** `--config-from-head`: gate a PR with its own configuration instead of the base's. */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --config-from-head flag
  configFromHead?: boolean;
  /** `--allow-plugins`: load configured plugins in a PR review. */
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --allow-plugins flag
  allowPlugins?: boolean;
  level?: string;
  levelFilter?: ReadonlyArray<Severity>;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --review flag
  review?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --suggest-fixes flag
  suggestFixes?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --apply-fixes flag
  applyFixes?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --fix-pr flag
  fixPr?: boolean;
  fixMinSeverity?: string;
  fixMinConfidence?: string;
  fixMaxFixes?: string;
  fixMaxFiles?: string;
  fixMaxLines?: string;
  /** `--fix-verify <commands>` as a string, or `false` from `--no-fix-verify`. */
  fixVerify?: string | boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --explain-score flag
  explainScore?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --no-history flag
  history?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --dry-run flag
  dryRun?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --non-interactive flag
  nonInteractive?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --ci flag
  ci?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --all-aspects flag
  allAspects?: boolean;

  failUnder?: string;
  projects?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --update-baseline flag
  updateBaseline?: boolean;
  baseline?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --update-bundle-baseline flag
  updateBundleBaseline?: boolean;

  falsePositives?: string;

  minConfidence?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --issues-only flag
  issuesOnly?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --set-commit-status flag
  setCommitStatus?: boolean;
  diffAware?: DiffAwareMode;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --only-changed-lines flag
  onlyChangedLines?: boolean;

  strictDiff?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --include-outside-diff flag
  includeOutsideDiff?: boolean;
  badgeOutput?: string;
  badgeSvgOutput?: string;
  scorecardOutput?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --benchmark flag
  benchmark?: boolean;
  benchmarkUrl?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --no-cache flag
  cache?: boolean;
  cachePath?: string;
  concurrency?: string;
  maxMemory?: string;
  aiBudget?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --ai-batch flag
  aiBatch?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --profile-timings flag
  profileTimings?: boolean;
  slackWebhook?: string;
  teamsWebhook?: string;
  hourlyRate?: string;
  debtCurrency?: string;
}

/**
 * Commander names an option after its flag (`--pr-url` → `prUrl`), but `CliOptions` spells
 * these fields out. Maps each such Commander name to its `CliOptions` field.
 */
export const commanderOptionAliases: Readonly<Record<string, keyof CliOptions>> = {
  prBase: 'pullRequestBase',
  prHead: 'pullRequestHead',
  prNumber: 'pullRequestNumber',
  prUrl: 'pullRequestUrl',
  openaiCompatibleKey: 'openAiCompatibleKey',
  azureOpenaiKey: 'azureOpenAiKey',
};

/**
 * Copies the values Commander stored under its own names (`prUrl`) to the `CliOptions` fields
 * the code reads (`pullRequestUrl`). Call it first in a command's action; it mutates `options`.
 */
export function applyCommanderOptionAliases(options: CliOptions): CliOptions {
  const record = options as Record<string, unknown>;
  for (const [commanderName, optionName] of Object.entries(commanderOptionAliases)) {
    const value = record[commanderName];
    if (value !== undefined && record[optionName] === undefined) {
      record[optionName] = value;
    }
  }
  return options;
}

let isNonInteractiveModeEnabled = false;

/** Enables CI mode: all interactive prompts are skipped and defaults are used. */
export function setNonInteractiveMode(isEnabled: boolean): void {
  isNonInteractiveModeEnabled = isEnabled;
}

export function isNonInteractiveMode(): boolean {
  return isNonInteractiveModeEnabled;
}

export function getOutputFilename(
  providedOutput: string | undefined,
  project: ProjectInfo,
  totalProjects: number,
  extension: string,
): string {
  if (providedOutput && totalProjects > 1) {
    const originalExtension = path.extname(providedOutput);
    const base = path.basename(providedOutput, originalExtension);
    const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
    return `${base}-${safeProjectName}.${extension}`;
  }
  if (providedOutput) {
    return providedOutput;
  }

  const now = new Date();
  const timestamp = `${now.getFullYear()}-${(now.getMonth() + 1)
    .toString()
    .padStart(2, '0')}-${now.getDate().toString().padStart(2, '0')}-${now
    .getHours()
    .toString()
    .padStart(2, '0')}${now.getMinutes().toString().padStart(2, '0')}${now
    .getSeconds()
    .toString()
    .padStart(2, '0')}`;

  const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
  if (project.isRoot) {
    return `${safeProjectName}-audit-${timestamp}.${extension}`;
  }
  const safeParentName = (project.parentName || 'root')
    .replaceAll(/[^a-z0-9]/gi, '-')
    .toLowerCase();
  return `${safeParentName}-${safeProjectName}-audit-${timestamp}.${extension}`;
}

export function getReportsDirectory(project: ProjectInfo): string {
  const safeProjectName = project.name.replaceAll(/[^a-z0-9]/gi, '-').toLowerCase();
  if (project.isRoot) {
    return path.resolve(process.cwd(), 'audit-reports', safeProjectName);
  }
  const safeParentName = (project.parentName || 'root')
    .replaceAll(/[^a-z0-9]/gi, '-')
    .toLowerCase();
  return path.resolve(process.cwd(), 'audit-reports', safeParentName, safeProjectName);
}
