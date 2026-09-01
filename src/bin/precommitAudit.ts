import chalk from 'chalk';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { filterAspectsByConfig } from './shared';
import { getAvailableAspects, type AspectMetadata } from '../config/aspects';
import { FileSystemAuditContext } from '../core/AuditContext';
import { AuditRunner } from '../core/AuditRunner';
import { loadConfig } from '../core/ConfigLoader';
import { detectProjectProfile } from '../core/ProjectProfileDetector';
import { type AuditIssue, type Severity } from '../types';
import { allSeverityLevels } from '../utils/levelFilter';

const execFileAsync = promisify(execFile);

/**
 * Aspects excluded from the fast subset even though they are PR-relevant and
 * need no Docker/local tooling: they call out to the network or need a build
 * artifact, which would make a pre-commit hook unpredictably slow.
 */
const slowFastModeExclusions = new Set<string>(['transitive-vulnerability-depth', 'bundle-budget']);

export function isFastModeEligible(aspect: AspectMetadata): boolean {
  if (!aspect.isPullRequestRelevant) return false;
  if (aspect.isDockerRequired === true) return false;
  if (aspect.isLocalToolingRequired === true) return false;
  if (slowFastModeExclusions.has(aspect.id)) return false;
  return aspect.create().aiMode === undefined;
}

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

export function severityAtLeast(severity: Severity, threshold: Severity): boolean {
  return allSeverityLevels.indexOf(severity) <= allSeverityLevels.indexOf(threshold);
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

export async function installHook(projectRoot: string): Promise<void> {
  const huskyDirectory = path.join(projectRoot, hooksDirectoryName);
  const huskyHookPath = path.join(huskyDirectory, preCommitHookFileName);

  let hasHusky = true;
  try {
    await fs.access(huskyDirectory);
  } catch {
    hasHusky = false;
  }

  const hookPath = hasHusky ? huskyHookPath : path.join(projectRoot, '.git', 'hooks', 'pre-commit');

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
      const hasMatchingIssue = issues.some((issue) => severityAtLeast(issue.severity, threshold));
      if (hasMatchingIssue) {
        process.exitCode = 1;
        console.error(chalk.red(`\n✗ Found issue(s) at or above severity '${threshold}'`));
      }
    }
  }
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
      ? availableAspects.filter((aspect) => aspect.isPullRequestRelevant)
      : availableAspects.filter((aspect) => isFastModeEligible(aspect));

  const projectProfile = await detectProjectProfile(projectRoot);
  const relevantAspects = candidateAspects.filter(
    (aspect) => aspect.relevance === undefined || aspect.relevance(projectProfile),
  );

  const selectedAspectIds = filterAspectsByConfig(
    relevantAspects.map((aspect) => aspect.id),
    config,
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
      runner.registerAspect(aspect.create(), aspect.category);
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

  applyFailureGates(
    result.overallScore,
    result.aspects.flatMap((aspect) => aspect.issues),
    options,
  );
}
