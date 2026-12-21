import chalk from 'chalk';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { filterAspectsByConfig, skipUnavailableDockerAspects } from './shared';
import { applyAspectFailureGate, evaluateAspectFailures, hasNoAuditResult } from '../cli/gating';
import { getAvailableAspects } from '../config/aspects';
import { isFastModeEligible, isProjectWideAspect } from '../config/fastAspects';
import { FileSystemAuditContext } from '../core/AuditContext';
import { AuditRunner } from '../core/AuditRunner';
import { loadConfig } from '../core/ConfigLoader';
import { detectProjectProfile } from '../core/ProjectProfileDetector';
import {
  type AspectId,
  type AuditCategory,
  type AuditConfig,
  type AuditIssue,
  type AuditResult,
  type Severity,
} from '../types';
import { allSeverityLevels, isSeverityAtLeast } from '../utils/levelFilter';

const execFileAsync = promisify(execFile);

export async function getStagedFiles(projectRoot: string): Promise<ReadonlyArray<string>> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
      { cwd: projectRoot },
    );
    return stdout
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
  } catch (error) {
    console.error(chalk.red('Failed to list staged files from git:'), error);
    return [];
  }
}

export function getSeverityColor(severity: Severity): (text: string) => string {
  if (severity === 'critical' || severity === 'high') return chalk.red;
  if (severity === 'medium') return chalk.yellow;
  return chalk.gray;
}

export function formatIssueLocation(issue: AuditIssue): string {
  if (!issue.filePath) return '';
  const lineSuffix = issue.line === undefined ? '' : `:${issue.line.toString()}`;
  return chalk.dim(` (${issue.filePath}${lineSuffix})`);
}

function printIssue(aspectName: string, issue: AuditIssue): void {
  const severityColor = getSeverityColor(issue.severity);
  const severityTag = severityColor(`[${issue.severity}]`);
  const location = formatIssueLocation(issue);
  console.log(`  ${severityTag} ${chalk.bold(aspectName)}: ${issue.message}${location}`);
}

const hooksDirectoryName = '.husky';
const preCommitHookFileName = 'pre-commit';
export const preCommitHookCommand = 'npx tech-audit-precommit';

/**
 * Resolves the directory git runs hooks from. Asking git (rather than assuming
 * `.git/hooks`) handles worktrees and submodules, where `.git` is a file, and a
 * configured `core.hooksPath`. Falls back to `.git/hooks` outside a git checkout.
 */
async function resolveGitHooksDirectory(projectRoot: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--git-path', 'hooks'], {
      cwd: projectRoot,
    });
    const hooksDirectory = stdout.trim();
    if (hooksDirectory !== '') return path.resolve(projectRoot, hooksDirectory);
  } catch {
    // Not a git checkout (or git is unavailable): use the conventional location.
  }
  return path.join(projectRoot, '.git', 'hooks');
}

export async function installHook(projectRoot: string): Promise<void> {
  const huskyDirectory = path.join(projectRoot, hooksDirectoryName);
  const huskyHookPath = path.join(huskyDirectory, preCommitHookFileName);

  let hasHusky = true;
  try {
    await fs.access(huskyDirectory);
  } catch {
    hasHusky = false;
  }

  const hookPath = hasHusky
    ? huskyHookPath
    : path.join(await resolveGitHooksDirectory(projectRoot), preCommitHookFileName);

  let existingContent = '';
  try {
    existingContent = await fs.readFile(hookPath, 'utf8');
  } catch {
    existingContent = hasHusky ? '' : '#!/bin/sh\n';
  }

  if (existingContent.includes(preCommitHookCommand)) {
    console.log(chalk.yellow(`Already installed in ${hookPath}`));
    return;
  }

  const separator = existingContent.endsWith('\n') || existingContent === '' ? '' : '\n';
  const updatedContent = `${existingContent}${separator}${preCommitHookCommand}\n`;

  await fs.mkdir(path.dirname(hookPath), { recursive: true });
  await fs.writeFile(hookPath, updatedContent);
  // The hook is invoked directly by git, so it must be executable, like the
  // pre-commit/pre-push scripts this project ships in .husky/.
  // eslint-disable-next-line sonarjs/file-permissions -- git hook scripts must be executable
  await fs.chmod(hookPath, 0o755);

  console.log(chalk.green(`Installed pre-commit fast mode in ${hookPath}`));
}

export interface PrecommitOptions {
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --install flag
  readonly install?: boolean;
  readonly failOn?: string;
  readonly failUnder?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --all-pr-aspects flag
  readonly allPrAspects?: boolean;
}

export function applyFailureGates(
  overallScore: number,
  issues: ReadonlyArray<AuditIssue>,
  options: PrecommitOptions,
): void {
  if (options.failUnder !== undefined) {
    const threshold = Number(options.failUnder);
    if (!Number.isNaN(threshold) && overallScore < threshold) {
      process.exitCode = 1;
      console.error(
        chalk.red(
          `\n✗ Overall score ${overallScore.toString()} is below the --fail-under threshold of ${threshold.toString()}`,
        ),
      );
    }
  }

  if (options.failOn !== undefined) {
    const failOn = options.failOn;
    const threshold = allSeverityLevels.find((level) => level === failOn);
    if (threshold === undefined) {
      console.warn(chalk.yellow(`Warning: invalid --fail-on value: ${failOn}`));
    } else {
      const hasMatchingIssue = issues.some((issue) => isSeverityAtLeast(issue.severity, threshold));
      if (hasMatchingIssue) {
        process.exitCode = 1;
        console.error(chalk.red(`\n✗ Found issue(s) at or above severity '${threshold}'`));
      }
    }
  }
}

/**
 * Every gate of the pre-commit audit. A check that threw or timed out has no result and so
 * no issues and no score: without the aspect failure gate (`gate.onAspectFailure`) a
 * timed-out security check would let the commit through.
 */
export function applyResultGates(
  result: AuditResult,
  config: AuditConfig,
  aspectCategories: ReadonlyMap<AspectId, AuditCategory>,
  options: PrecommitOptions,
): void {
  applyAspectFailureGate(evaluateAspectFailures(result, config, aspectCategories));

  // Without a single result there is no score or issue list to gate on.
  if (hasNoAuditResult(result)) return;
  applyFailureGates(
    result.overallScore,
    result.aspects.flatMap((aspect) => aspect.issues),
    options,
  );
}

export async function runPrecommitAudit(options: PrecommitOptions): Promise<void> {
  const projectRoot = process.cwd();

  const stagedFiles = await getStagedFiles(projectRoot);
  if (stagedFiles.length === 0) {
    console.log(chalk.blue('No staged files to audit.'));
    return;
  }

  const config = await loadConfig(projectRoot);
  const availableAspects = getAvailableAspects();
  const candidateAspects =
    options.allPrAspects === true
      ? availableAspects.filter(
          // Staged files alone cannot show what a project-wide aspect needs.
          (aspect) => aspect.isPullRequestRelevant && !isProjectWideAspect(aspect.id),
        )
      : availableAspects.filter((aspect) => isFastModeEligible(aspect));

  const projectProfile = await detectProjectProfile(projectRoot);
  const relevantAspects = candidateAspects.filter(
    (aspect) => aspect.relevance === undefined || aspect.relevance(projectProfile),
  );

  // `--all-pr-aspects` can select Docker-based aspects; skip them (with a warning) without Docker.
  const { runnableAspectIds: selectedAspectIds } = await skipUnavailableDockerAspects(
    filterAspectsByConfig(
      relevantAspects.map((aspect) => aspect.id),
      config,
    ),
    relevantAspects,
  );

  if (selectedAspectIds.length === 0) {
    console.log(chalk.yellow('No aspects to run in fast mode for this project.'));
    return;
  }

  const context = new FileSystemAuditContext(
    projectRoot,
    [...stagedFiles],
    undefined,
    undefined,
    projectRoot,
    config,
    undefined,
    'HEAD',
    true,
  );

  const runner = new AuditRunner();
  for (const id of selectedAspectIds) {
    const aspect = availableAspects.find((candidate) => candidate.id === id);
    if (aspect) {
      runner.registerAspect(aspect.create(), aspect.category, {
        isDockerRequired: aspect.isDockerRequired,
      });
    }
  }

  console.log(
    chalk.blue(
      `Auditing ${stagedFiles.length.toString()} staged file(s) with ${selectedAspectIds.length.toString()} fast aspect(s)...`,
    ),
  );

  const result = await runner.run(context);

  const issueCount = result.aspects.reduce((total, aspect) => total + aspect.issues.length, 0);
  console.log(chalk.bold(`\nOverall score: ${result.overallScore.toString()}/100`));

  if (issueCount === 0) {
    console.log(chalk.green('No issues found on staged changes.'));
  } else {
    console.log(chalk.bold(`${issueCount.toString()} issue(s) found:`));
    for (const aspect of result.aspects) {
      for (const issue of aspect.issues) {
        printIssue(aspect.aspectName, issue);
      }
    }
  }

  const aspectCategories = new Map(
    availableAspects.map((aspect) => [aspect.id, aspect.category] as const),
  );
  applyResultGates(result, config, aspectCategories, options);
}
