import chalk from 'chalk';
import path from 'node:path';

import { isNonInteractiveMode, type CliOptions } from '../cli/options';
import { type FixSkipReason } from '../core/FixApplier';
import {
  type RemediationGuardrailOverrides,
  type RemediationGuardrails,
  type RemediationRejectionReason,
  type RemediationResult,
} from '../core/RemediationOrchestrator';
import { type AiService } from '../services/AiService';
import {
  type AuditConfig,
  type AuditIssue,
  type AuditResult,
  type Confidence,
  type FixSuggestion,
  type FixSuggestionsResult,
  type Severity,
} from '../types';
import { allConfidenceLevels } from '../utils/confidenceFilter';
import { allSeverityLevels } from '../utils/levelFilter';

export function createProjectFileReader(
  projectRoot: string,
): (filePath: string) => Promise<string> {
  return async (filePath: string): Promise<string> => {
    const fs = await import('node:fs/promises');
    const absolutePath = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
    return fs.readFile(absolutePath, 'utf8');
  };
}

export function createProjectFileWriter(
  projectRoot: string,
): (filePath: string, content: string) => Promise<void> {
  return async (filePath: string, content: string): Promise<void> => {
    const fs = await import('node:fs/promises');
    const absolutePath = path.isAbsolute(filePath) ? filePath : path.resolve(projectRoot, filePath);
    await fs.writeFile(absolutePath, content, 'utf8');
  };
}

export async function shouldRunFixSuggestions(
  aiService: AiService | undefined,
  options: CliOptions,
  promptMessage = 'Would you like AI to generate fix suggestions for found issues?',
  promptDefault = false,
): Promise<boolean> {
  if (!aiService) return false;
  if (options.suggestFixes === true || options.applyFixes === true || options.fixPr === true) {
    return true;
  }
  if (isNonInteractiveMode()) return false;

  const inquirerModule = await import('inquirer');
  const inquirer = inquirerModule.default;
  const { shouldSuggest } = (await inquirer.prompt([
    {
      type: 'confirm',
      name: 'shouldSuggest',
      message: promptMessage,
      default: promptDefault,
    },
  ])) as { shouldSuggest: boolean };
  return shouldSuggest;
}

export function parsePositiveIntegerOption(
  value: string | undefined,
  flagName: string,
): number | undefined {
  if (value === undefined) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    console.warn(
      chalk.yellow(`Ignoring ${flagName}: expected a positive integer, got "${value}".`),
    );
    return undefined;
  }
  return parsed;
}

export function parseSeverityOption(
  value: string | undefined,
  flagName: string,
): Severity | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!allSeverityLevels.includes(normalized as Severity)) {
    console.warn(
      chalk.yellow(
        `Ignoring ${flagName}: expected one of ${allSeverityLevels.join(', ')}, got "${value}".`,
      ),
    );
    return undefined;
  }
  return normalized as Severity;
}

export function parseConfidenceOption(
  value: string | undefined,
  flagName: string,
): Confidence | undefined {
  if (value === undefined) {
    return undefined;
  }
  const normalized = value.trim().toLowerCase();
  if (!(allConfidenceLevels as ReadonlyArray<string>).includes(normalized)) {
    console.warn(
      chalk.yellow(
        `Ignoring ${flagName}: expected one of ${allConfidenceLevels.join(', ')}, got "${value}".`,
      ),
    );
    return undefined;
  }
  return normalized as Confidence;
}

/** Translates the `--fix-*` flags into guardrail overrides for the remediator. */
export function resolveRemediationOverrides(options: CliOptions): RemediationGuardrailOverrides {
  const minSeverity = parseSeverityOption(options.fixMinSeverity, '--fix-min-severity');
  const minConfidence = parseConfidenceOption(options.fixMinConfidence, '--fix-min-confidence');
  const maxFixes = parsePositiveIntegerOption(options.fixMaxFixes, '--fix-max-fixes');
  const maxFiles = parsePositiveIntegerOption(options.fixMaxFiles, '--fix-max-files');
  const maxChangedLinesPerFix = parsePositiveIntegerOption(options.fixMaxLines, '--fix-max-lines');

  const verifyCommands =
    typeof options.fixVerify === 'string'
      ? options.fixVerify
          .split(',')
          .map((command) => command.trim())
          .filter((command) => command.length > 0)
      : undefined;

  return {
    ...(minSeverity === undefined ? {} : { minSeverity }),
    ...(minConfidence === undefined ? {} : { minConfidence }),
    ...(maxFixes === undefined ? {} : { maxFixes }),
    ...(maxFiles === undefined ? {} : { maxFiles }),
    ...(maxChangedLinesPerFix === undefined ? {} : { maxChangedLinesPerFix }),
    ...(verifyCommands === undefined ? {} : { verifyCommands }),
    ...(options.fixVerify === false ? { isVerificationEnabled: false } : {}),
  };
}

export async function readPackageScripts(
  projectRoot: string,
): Promise<Readonly<Record<string, string>>> {
  const fs = await import('node:fs/promises');
  try {
    const content = await fs.readFile(path.join(projectRoot, 'package.json'));
    const parsed = JSON.parse(content.toString()) as {
      scripts?: Readonly<Record<string, string>>;
    };
    return parsed.scripts ?? {};
  } catch {
    return {};
  }
}

export function logRemediationOutcome(
  result: RemediationResult,
  describeRejectionReason: (reason: RemediationRejectionReason) => string,
  describeSkipReason: (reason: FixSkipReason) => string,
): void {
  console.log(
    chalk.green(
      `Applied ${result.applied.length.toString()} fix(es) across ${result.changedFiles.length.toString()} file(s).`,
    ),
  );
  for (const applied of result.applied) {
    console.log(chalk.dim(`  ✓ ${applied.filePath} — ${applied.suggestion.issue.message}`));
  }

  const notApplied = [
    ...result.rejected.map(
      (rejected) =>
        `${rejected.suggestion.filePath} — ${rejected.suggestion.issue.message} (${describeRejectionReason(rejected.reason)})`,
    ),
    ...result.skipped.map(
      (skipped) =>
        `${skipped.filePath} — ${skipped.suggestion.issue.message} (${describeSkipReason(skipped.reason)})`,
    ),
  ];
  if (notApplied.length > 0) {
    console.log(
      chalk.yellow(`Left ${notApplied.length.toString()} suggestion(s) for a human to handle:`),
    );
    for (const description of notApplied) {
      console.log(chalk.dim(`  ~ ${description}`));
    }
  }

  for (const command of result.verification?.commands ?? []) {
    const label = command.isSuccess ? chalk.green('✓') : chalk.red('✗');
    console.log(`  ${label} ${command.command}`);
  }

  if (result.didRevert) {
    console.log(chalk.red('Rolled back every applied fix because verification failed.'));
    const failedCommand = result.verification?.commands.find((command) => !command.isSuccess);
    if (failedCommand) {
      console.log(chalk.dim(failedCommand.output));
    }
  }

  if (result.pullRequest?.branch !== undefined) {
    console.log(
      chalk.green(
        `Created branch "${result.pullRequest.branch}" from "${result.pullRequest.baseBranch}".`,
      ),
    );
  }
  if (result.pullRequest?.pullRequestUrl !== undefined) {
    console.log(chalk.green(`Opened fix pull request: ${result.pullRequest.pullRequestUrl}`));
  }
  if (result.warning !== undefined) {
    console.log(chalk.yellow(result.warning));
  }
}

/**
 * Runs the agentic-remediation loop over the generated fix suggestions: gate by
 * guardrails, apply, verify, and (for `--fix-pr`) open a pull request that links
 * back to the audit it came from.
 */
export async function runAgenticRemediation(
  fixResult: FixSuggestionsResult,
  auditResult: AuditResult,
  projectRoot: string,
  outputPath: string,
  options: CliOptions,
  config: AuditConfig,
): Promise<void> {
  const {
    runRemediation,
    resolveRemediationGuardrails,
    resolveVerificationCommands,
    describeRejectionReason,
  } = await import('../core/RemediationOrchestrator');
  const { describeSkipReason } = await import('../core/FixApplier');
  const { linkFixPullRequestToSource } = await import('../utils/fixPullRequest');

  const baseGuardrails = resolveRemediationGuardrails(
    config.remediation,
    resolveRemediationOverrides(options),
  );
  const verifyCommands = resolveVerificationCommands(
    baseGuardrails,
    await readPackageScripts(projectRoot),
  );
  const guardrails: RemediationGuardrails = { ...baseGuardrails, verifyCommands };

  const shouldOpenPullRequest = options.fixPr === true;
  console.log(
    chalk.cyan(
      `\nApplying fixes under remediation guardrails (min severity ${guardrails.minSeverity}, ` +
        `min confidence ${guardrails.minConfidence}, max ${guardrails.maxFixes.toString()} fix(es) ` +
        `across ${guardrails.maxFiles.toString()} file(s))...`,
    ),
  );
  if (verifyCommands.length > 0) {
    console.log(chalk.dim(`Verification: ${verifyCommands.join(' && ')}`));
  } else {
    console.log(chalk.yellow('Verification is disabled; fixes are applied unverified.'));
  }

  const sourcePullRequestNumber =
    options.pullRequestNumber === undefined
      ? undefined
      : Number.parseInt(options.pullRequestNumber, 10);

  const result = await runRemediation({
    fixResult,
    projectRoot,
    guardrails,
    io: {
      readFile: createProjectFileReader(projectRoot),
      writeFile: createProjectFileWriter(projectRoot),
    },
    shouldOpenPullRequest,
    auditContext: {
      projectName: auditResult.projectName,
      timestamp: auditResult.timestamp,
      overallScore: auditResult.overallScore,
      reportPath: outputPath,
      ...(sourcePullRequestNumber !== undefined && Number.isInteger(sourcePullRequestNumber)
        ? { sourcePullRequestNumber }
        : {}),
    },
  });

  logRemediationOutcome(result, describeRejectionReason, describeSkipReason);

  if (result.status === 'no-eligible-fixes') {
    console.log(
      chalk.yellow(
        'No suggestion passed the remediation guardrails; see the fix report for the full list.',
      ),
    );
  }

  const fixPullRequestUrl = result.pullRequest?.pullRequestUrl;
  if (
    fixPullRequestUrl !== undefined &&
    sourcePullRequestNumber !== undefined &&
    Number.isInteger(sourcePullRequestNumber)
  ) {
    const warning = linkFixPullRequestToSource({
      cwd: projectRoot,
      sourcePullRequestNumber,
      fixPullRequestUrl,
    });
    console.log(
      warning === undefined
        ? chalk.green(`Linked the fix pull request from #${sourcePullRequestNumber.toString()}.`)
        : chalk.yellow(warning),
    );
  }
}

export async function runFixSuggestions(
  result: AuditResult,
  aiService: AiService,
  projectRoot: string,
  outputPath: string,
  options: CliOptions,
  config: AuditConfig,
): Promise<void> {
  const fs = await import('node:fs/promises');
  const { generateFixSuggestions, formatFixSuggestionsAsMarkdown } =
    await import('../core/FixSuggester');

  console.log(chalk.cyan('\nGenerating AI fix suggestions for found issues...'));

  const fixResult = await generateFixSuggestions(
    result,
    aiService,
    createProjectFileReader(projectRoot),
    projectRoot,
  );
  const fixMarkdown = formatFixSuggestionsAsMarkdown(fixResult, projectRoot);

  const fixPath = outputPath.replace(/\.\w+$/, '-fixes.md');
  await fs.writeFile(fixPath, fixMarkdown);
  console.log(chalk.green(`Fix suggestions saved to: ${fixPath}`));
  console.log(
    chalk.bold(
      `Issues Processed: ${fixResult.totalIssuesProcessed.toString()} | Suggestions Generated: ${fixResult.totalSuggestionsGenerated.toString()}`,
    ),
  );

  if ((options.applyFixes === true || options.fixPr === true) && fixResult.suggestions.length > 0) {
    await runAgenticRemediation(fixResult, result, projectRoot, outputPath, options, config);
  }
}

export async function generateFixesForIssues(
  issues: ReadonlyArray<AuditIssue>,
  aiService: AiService,
  projectRoot: string,
  projectName: string,
): Promise<ReadonlyMap<AuditIssue, FixSuggestion>> {
  const { generateFixSuggestionsForIssues } = await import('../core/FixSuggester');

  const fixResult = await generateFixSuggestionsForIssues(
    issues,
    aiService,
    createProjectFileReader(projectRoot),
    projectRoot,
    projectName,
  );

  // FixSuggester copies issue objects, so match suggestions back by content
  const fixes = new Map<AuditIssue, FixSuggestion>();
  for (const suggestion of fixResult.suggestions) {
    const match = issues.find(
      (issue) =>
        !fixes.has(issue) &&
        issue.message === suggestion.issue.message &&
        issue.line === suggestion.issue.line &&
        issue.severity === suggestion.issue.severity,
    );
    if (match) {
      fixes.set(match, suggestion);
    }
  }
  return fixes;
}
