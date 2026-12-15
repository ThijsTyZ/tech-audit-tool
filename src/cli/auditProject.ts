import chalk from 'chalk';
import fastGlob from 'fast-glob';
import ignore, { type Ignore } from 'ignore';
import fs from 'node:fs/promises';
import path from 'node:path';

import { createConsensusVerifier } from '../cli/aiSetup';
import { printAiConsensusSummary, printAiUsageSummary } from '../cli/aiUsageSummary';
import { filterAspectsByConfig } from '../cli/aspectSelection';
import { postToAzureDevOps } from '../cli/azureDevOpsPullRequest';
import { postToBitbucket } from '../cli/bitbucketPullRequest';
import { setPullRequestCommitStatus } from '../cli/commitStatus';
import { resolveConfigFileReader } from '../cli/configSource';
import { ingestFalsePositiveMarksFromPr } from '../cli/falsePositiveMarks';
import {
  applyAspectFailureGate,
  applyBudgetGate,
  applyFailUnderThreshold,
  evaluateAspectFailures,
  hasNoAuditResult,
  findBudgetOverruns,
  logTechDebtSummary,
  resolveMinConfidence,
  resolveTechDebtOptions,
} from '../cli/gating';
import { postToGitHub } from '../cli/githubPullRequest';
import { postToGitlab } from '../cli/gitlabMergeRequest';
import {
  getOutputFilename,
  getReportsDirectory,
  type CliOptions,
  type ProjectInfo,
} from '../cli/options';
import {
  applyPeerBenchmark,
  sendWebhookNotifications,
  writeBadgeFile,
  writeScorecardFile,
} from '../cli/outputs';
import { printTimingsTable } from '../cli/profileTimings';
import { runFixSuggestions, shouldRunFixSuggestions } from '../cli/remediation';
import {
  generateReport,
  runAiReview,
  runStakeholderSummary,
  shouldRunAiReview,
  shouldRunStakeholderSummary,
  writeReportToFile,
} from '../cli/reporting';
import { type AspectMetadata } from '../config/aspects';
import { FileSystemAuditContext } from '../core/AuditContext';
import { loadConfig } from '../core/ConfigLoader';
import { computeQualityDebt } from '../core/QualityDebt';
import { type ScoreComparison } from '../core/ScoreHistory';
import { estimateTechDebt } from '../core/TechDebt';
import {
  deltasToCounts,
  describeTypeSafetyCounts,
  isTypeSafetyRegression,
} from '../core/TypeSafetyTrend';
import { type AiService } from '../services/AiService';
import {
  type AspectId,
  type AuditCategory,
  type AuditConfig,
  type AuditResult,
  type SkippedAspect,
} from '../types';
import { filterResultsByLevel } from '../utils/levelFilter';
import { resolveCacheFilePath, ResultCache } from '../utils/resultCache';

/** The project's `.gitignore` rules, or undefined when it has none. */
async function loadGitignore(projectPath: string): Promise<Ignore | undefined> {
  try {
    const gitignoreContent = await fs.readFile(path.join(projectPath, '.gitignore'), 'utf8');
    return ignore().add(gitignoreContent);
  } catch {
    return undefined;
  }
}

/** The type-safety trend as an extra console line, or '' when it was not recorded. */
function formatTypeSafetyTrendLine(scoreComparison: ScoreComparison): string {
  if (scoreComparison.typeSafetyTrend === undefined) return '';
  const counts = deltasToCounts(scoreComparison.typeSafetyTrend);
  const text = `Type-safety trend: ${describeTypeSafetyCounts(counts).replaceAll('`', '')} since last audit`;
  return `\n${isTypeSafetyRegression(counts) ? chalk.yellow(text) : chalk.cyan(text)}`;
}

/**
 * Lists the project's files, minus build output, sub-projects, configured ignores and
 * `.gitignore`d paths. Paths are streamed and filtered one by one, so a repository with tens
 * of thousands of files never holds the unfiltered list as well as the filtered one.
 */
export async function collectProjectFiles(
  project: ProjectInfo,
  allProjects: ReadonlyArray<ProjectInfo>,
  configIgnorePatterns: ReadonlyArray<string>,
): Promise<ReadonlyArray<string>> {
  const subProjectIgnorePatterns = project.isRoot
    ? allProjects.filter((p) => !p.isRoot).map((p) => `${path.relative(project.path, p.path)}/**`)
    : [];
  const gitignore = await loadGitignore(project.path);

  const files: Array<string> = [];
  const entries = fastGlob.stream(['**/*'], {
    cwd: project.path,
    ignore: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/.git/**',
      '**/coverage/**',
      '**/.idea/**',
      '**/.vscode/**',
      ...subProjectIgnorePatterns,
      ...configIgnorePatterns,
    ],
    dot: true,
  });
  for await (const entry of entries) {
    const file = String(entry);
    if (gitignore?.ignores(file) !== true) files.push(file);
  }
  return files;
}

function resolveDiffAwareConfig(
  rawConfig: AuditConfig,
  options: CliOptions,
  isPrMode: boolean,
): AuditConfig['diffAware'] {
  const rawDiffAware =
    options.diffAware ??
    (options.onlyChangedLines === true || options.strictDiff === true ? 'suppress' : undefined);

  if (rawDiffAware !== undefined) {
    return { ...rawConfig.diffAware, mode: rawDiffAware };
  }
  if (isPrMode && rawConfig.diffAware?.mode === undefined) {
    return { ...rawConfig.diffAware, mode: 'suppress' };
  }
  return rawConfig.diffAware;
}

export function applyDiffAwareToConfig(
  rawConfig: AuditConfig,
  options: CliOptions,
  isPrMode: boolean,
): AuditConfig {
  const diffAware = resolveDiffAwareConfig(rawConfig, options, isPrMode);
  if (diffAware !== undefined) {
    return { ...rawConfig, diffAware };
  }
  return rawConfig;
}

/**
 * Applies `--concurrency`, which overrides the config's `concurrency`. An invalid value is
 * reported and ignored, so a typo never silently serialises (or floods) a run.
 */
export function applyConcurrencyOption(config: AuditConfig, options: CliOptions): AuditConfig {
  if (options.concurrency === undefined) return config;
  const concurrency = Number(options.concurrency);
  if (!Number.isInteger(concurrency) || concurrency < 1) {
    console.warn(
      chalk.yellow(
        `Warning: invalid --concurrency value "${options.concurrency}"; expected a positive integer. Ignoring it.`,
      ),
    );
    return config;
  }
  return { ...config, concurrency };
}

/**
 * Applies `--max-memory`, which overrides the config's `largeRepository.maxMemoryMb`. An
 * invalid value is reported and ignored.
 */
export function applyMaxMemoryOption(config: AuditConfig, options: CliOptions): AuditConfig {
  if (options.maxMemory === undefined) return config;
  const maxMemoryMb = Number(options.maxMemory);
  if (!Number.isInteger(maxMemoryMb) || maxMemoryMb < 1) {
    console.warn(
      chalk.yellow(
        `Warning: invalid --max-memory value "${options.maxMemory}"; expected a positive number of MB. Ignoring it.`,
      ),
    );
    return config;
  }
  return { ...config, largeRepository: { ...config.largeRepository, maxMemoryMb } };
}

/**
 * Applies `--ai-budget`, which overrides the config's `aiCost.budgetUsd`. An invalid value is
 * reported and ignored rather than silently running without a limit the user asked for.
 */
export function applyAiBudgetOption(config: AuditConfig, options: CliOptions): AuditConfig {
  if (options.aiBudget === undefined) return config;
  const budgetUsd = Number(options.aiBudget);
  if (!Number.isFinite(budgetUsd) || budgetUsd <= 0) {
    console.warn(
      chalk.yellow(
        `Warning: invalid --ai-budget value "${options.aiBudget}"; expected a positive amount in USD. Ignoring it.`,
      ),
    );
    return config;
  }
  return { ...config, aiCost: { ...config.aiCost, budgetUsd } };
}

/** The AI aspect timeout in batch mode, when the config sets none: batches can take an hour. */
export const batchAiAspectTimeoutMs = 3_600_000;

/**
 * Applies `--ai-batch`: AI calls then wait for their batch to end, which can take far longer
 * than the default AI aspect timeout, so that timeout is raised unless the config sets one.
 */
export function applyAiBatchOption(config: AuditConfig, options: CliOptions): AuditConfig {
  if (options.aiBatch !== true || config.aiAspectTimeoutMs !== undefined) return config;
  return { ...config, aiAspectTimeoutMs: batchAiAspectTimeoutMs };
}

async function buildAuditContext(
  project: ProjectInfo,
  allProjects: ReadonlyArray<ProjectInfo>,
  files: Array<string>,
  aiService: AiService | undefined,
  rootDirectory: string,
  options: CliOptions,
): Promise<{ context: FileSystemAuditContext }> {
  const workspacePaths = allProjects
    .filter((p) => p.path !== project.path)
    .map((p) => path.relative(project.path, p.path));

  const context = new FileSystemAuditContext(
    project.path,
    files,
    workspacePaths,
    aiService,
    rootDirectory,
    {},
    options.pullRequestBase,
    options.pullRequestHead,
  );

  const rawConfig = await loadConfig(
    project.path,
    undefined,
    await resolveConfigFileReader(project.path, options),
  );
  const loadedConfig = applyDiffAwareToConfig(rawConfig, options, context.isPullRequestMode);

  context.config = loadedConfig;
  if (options.pullRequestTitle !== undefined) {
    context.pullRequestTitle = options.pullRequestTitle;
  }
  if (options.pullRequestDescription !== undefined) {
    context.pullRequestDescription = options.pullRequestDescription;
  }
  return { context };
}

export interface DockerAspectSelection {
  /** The selected aspects that can run. */
  readonly runnableAspectIds: ReadonlyArray<AspectId>;
  /** Docker-based aspects left out because Docker is unavailable, with the reason. */
  readonly skippedAspects: ReadonlyArray<SkippedAspect>;
}

/** Why host-executed project tooling does not run on a fork PR. */
export const forkToolingSkipReason =
  "Not run on a fork PR: it executes the fork's own code (tool configuration, compiler or package manager) on this machine. Pass --allow-fork-tooling to run it anyway";

/**
 * Splits off the selected aspects that execute the checkout's own code on the host when the
 * reviewed PR comes from a fork, unless `--allow-fork-tooling`. A fork's author is unknown, and
 * that code would run on the reviewer's machine. The skipped aspects are reported with the
 * reason and left out of the score; Docker-based aspects stay, they run in a sandbox.
 */
export function skipForkProjectTooling(
  selection: DockerAspectSelection,
  availableAspects: ReadonlyArray<AspectMetadata>,
  options: Pick<CliOptions, 'isForkPullRequest' | 'allowForkTooling'>,
): DockerAspectSelection {
  if (options.isForkPullRequest !== true || options.allowForkTooling === true) {
    return selection;
  }
  const toolingAspects = selection.runnableAspectIds
    .map((id) => availableAspects.find((aspect) => aspect.id === id))
    .filter((aspect): aspect is AspectMetadata => aspect?.isProjectCodeExecutedOnHost === true);
  if (toolingAspects.length === 0) {
    return selection;
  }

  const skippedIds = new Set(toolingAspects.map((aspect) => aspect.id));
  console.warn(
    chalk.yellow(
      `Fork PR: not running ${toolingAspects.map((aspect) => aspect.name).join(', ')}, ` +
        "because they execute the fork's own code on this machine. They are listed as skipped " +
        'in the report. Pass --allow-fork-tooling to run them anyway.',
    ),
  );
  return {
    runnableAspectIds: selection.runnableAspectIds.filter((id) => !skippedIds.has(id)),
    skippedAspects: [
      ...selection.skippedAspects,
      ...toolingAspects.map((aspect) => ({
        aspectId: aspect.id,
        aspectName: aspect.name,
        reason: forkToolingSkipReason,
      })),
    ],
  };
}

/**
 * Throws when Docker was unavailable for every selected aspect: nothing would be audited, so
 * an (empty) report would only hide the problem.
 */
export function assertSomeAspectCanRun(selection: DockerAspectSelection): void {
  const [firstSkipped] = selection.skippedAspects;
  if (selection.runnableAspectIds.length === 0 && firstSkipped !== undefined) {
    throw new Error(
      `${firstSkipped.reason}, and every selected aspect needs Docker. ` +
        'Start Docker, or select aspects that do not need it.',
    );
  }
}

/**
 * Splits off the selected aspects that need Docker when Docker is not installed or not
 * running, so the audit still completes (with a warning) instead of failing. The skipped
 * aspects are reported with the reason and left out of the score.
 */
export async function skipUnavailableDockerAspects(
  filteredAspectIds: ReadonlyArray<AspectId>,
  availableAspects: ReadonlyArray<AspectMetadata>,
): Promise<DockerAspectSelection> {
  const dockerAspects = filteredAspectIds
    .map((id) => availableAspects.find((aspect) => aspect.id === id))
    .filter((aspect): aspect is AspectMetadata => aspect?.isDockerRequired === true);
  if (dockerAspects.length === 0) {
    return { runnableAspectIds: filteredAspectIds, skippedAspects: [] };
  }

  const { getDockerUnavailableReason } = await import('../utils/docker');
  const unavailableReason = getDockerUnavailableReason();
  if (unavailableReason === undefined) {
    return { runnableAspectIds: filteredAspectIds, skippedAspects: [] };
  }

  const skippedIds = new Set(dockerAspects.map((aspect) => aspect.id));
  const runnableAspectIds = filteredAspectIds.filter((id) => !skippedIds.has(id));
  console.warn(
    chalk.yellow(
      `Warning: ${unavailableReason}. Skipping the aspects that need Docker: ` +
        `${dockerAspects.map((aspect) => aspect.name).join(', ')}. ` +
        'They are listed as skipped in the report and do not affect the score.',
    ),
  );
  return {
    runnableAspectIds,
    skippedAspects: dockerAspects.map((aspect) => ({
      aspectId: aspect.id,
      aspectName: aspect.name,
      reason: unavailableReason,
    })),
  };
}

/**
 * `--update-baseline`: records the currently reported issues as the baseline. A run in which
 * no aspect produced a result leaves the existing baseline untouched, because writing its
 * empty issue list would drop every baselined issue. Returns whether the file was written.
 */
export async function updateBaseline(
  project: ProjectInfo,
  projectCount: number,
  result: AuditResult,
  baselinePath: string | undefined,
): Promise<boolean> {
  if (hasNoAuditResult(result)) {
    console.error(
      chalk.red(
        'Baseline not updated: no aspect produced a result, so the existing baseline is left untouched.',
      ),
    );
    return false;
  }

  if (projectCount > 1 && baselinePath !== undefined && path.isAbsolute(baselinePath)) {
    console.warn(
      chalk.yellow(
        `Warning: An absolute baseline path is shared across all ${projectCount.toString()} projects, so each project's baseline overwrites the previous one. Use a relative path (resolved per project) to keep separate baselines.`,
      ),
    );
  }
  const { writeBaseline } = await import('../core/Baseline');
  const { filePath, count } = await writeBaseline(project.path, result, baselinePath);
  console.log(
    chalk.green(
      `Baseline written to ${filePath} (${count.toString()} issue${count === 1 ? '' : 's'} recorded).`,
    ),
  );
  const failedNames = (result.failedAspects ?? []).map((aspect) => aspect.aspectName);
  if (failedNames.length > 0) {
    console.warn(
      chalk.yellow(
        `Warning: the baseline does not contain the issues of the aspect(s) that failed to run (${failedNames.join(', ')}). Run --update-baseline again once they succeed.`,
      ),
    );
  }
  return true;
}

export async function auditProject(
  project: ProjectInfo,
  allProjects: ReadonlyArray<ProjectInfo>,
  selectedAspectIds: ReadonlyArray<AspectId>,
  availableAspects: ReadonlyArray<AspectMetadata>,
  aiService: AiService | undefined,
  rootDirectory: string,
  options: CliOptions,
): Promise<void> {
  const { reportGenerator } = await import('../core/ReportGenerator');
  const { htmlReporter } = await import('../reporters/HtmlReporter');
  const { jsonReporter } = await import('../reporters/JsonReporter');
  const { promptReporter } = await import('../reporters/PromptReporter');
  const { sarifReporter } = await import('../reporters/SarifReporter');
  const { pdfReporter } = await import('../reporters/PdfReporter');
  const { AuditRunner, defaultAspectConcurrency, mergeSkippedAspects } =
    await import('../core/AuditRunner');
  const { addProjectToHistory } = await import('../utils/projectHistory');

  console.log(
    chalk.magenta.bold(
      `\n\n>>> Auditing Project: ${project.name} (${project.isRoot ? 'Root' : 'Sub-project'})`,
    ),
  );

  // In a PR review: the base's configuration, baseline and false positives (see configSource).
  const readConfigFile = await resolveConfigFileReader(project.path, options);
  const rawConfig = await loadConfig(project.path, undefined, readConfigFile);
  const config = applyMaxMemoryOption(
    applyAiBatchOption(
      applyAiBudgetOption(
        applyConcurrencyOption(
          applyDiffAwareToConfig(rawConfig, options, Boolean(options.pullRequestBase)),
          options,
        ),
        options,
      ),
      options,
    ),
    options,
  );

  const configIgnorePatterns = config.ignore ?? [];
  const files = await collectProjectFiles(project, allProjects, configIgnorePatterns);
  const { context } = await buildAuditContext(
    project,
    allProjects,
    [...files],
    aiService,
    rootDirectory,
    options,
  );

  // `--update-bundle-baseline` reaches the bundle-budget aspect through the config it reads.
  context.config =
    options.updateBundleBaseline === true
      ? { ...config, bundleBudget: { ...config.bundleBudget, shouldUpdateBaseline: true } }
      : config;

  const dockerSelection = await skipUnavailableDockerAspects(
    filterAspectsByConfig(selectedAspectIds, config),
    availableAspects,
  );
  assertSomeAspectCanRun(dockerSelection);
  const { runnableAspectIds: filteredAspectIds, skippedAspects } = skipForkProjectTooling(
    dockerSelection,
    availableAspects,
    options,
  );

  const runner = new AuditRunner();
  for (const id of filteredAspectIds) {
    const aspect = availableAspects.find((a) => a.id === id);
    if (aspect) {
      runner.registerAspect(aspect.create(), aspect.category, {
        isDockerRequired: aspect.isDockerRequired,
      });
    }
  }

  const isCacheEnabled = options.cache !== false && config.cache?.enabled !== false;
  const resultCache = isCacheEnabled
    ? await ResultCache.load(
        resolveCacheFilePath(project.path, options.cachePath ?? config.cache?.path),
      )
    : undefined;

  const shouldProfileTimings = options.profileTimings === true;
  const consensusVerifier = createConsensusVerifier(config.ai?.consensus, aiService, options);
  const consensusSeverities = config.ai?.consensus?.severities;
  const initialResult = await runner.run(context, {
    ...(resultCache === undefined ? {} : { cache: resultCache }),
    ...(shouldProfileTimings ? { shouldProfileTimings } : {}),
    ...(consensusVerifier === undefined
      ? {}
      : {
          consensus: {
            verifier: consensusVerifier,
            ...(consensusSeverities === undefined ? {} : { severities: consensusSeverities }),
          },
        }),
  });
  if (initialResult.aiConsensus !== undefined) {
    printAiConsensusSummary(initialResult.aiConsensus);
  }
  await resultCache?.save();
  if (initialResult.aiUsage !== undefined) {
    printAiUsageSummary(initialResult.aiUsage);
  }
  if (initialResult.aspectTimings !== undefined) {
    printTimingsTable(
      initialResult.aspectTimings,
      (config.concurrency ?? defaultAspectConcurrency()) !== 1,
    );
  }
  const baseResult = {
    ...initialResult,
    projectName: project.name,
    ...mergeSkippedAspects(initialResult.skippedAspects, skippedAspects),
  };

  const baselinePath = options.baseline ?? config.baseline?.path;

  const aspectCategoryMap = new Map<AspectId, AuditCategory>();
  for (const aspect of availableAspects) {
    aspectCategoryMap.set(aspect.id, aspect.category);
  }

  if (options.updateBaseline === true) {
    await updateBaseline(project, allProjects.length, baseResult, baselinePath);
    // The baseline-only run skips the reports, so the gate is the one place where a failed
    // aspect still shows up (and fails the run when `gate.onAspectFailure` says so).
    applyAspectFailureGate(evaluateAspectFailures(baseResult, config, aspectCategoryMap));
    return;
  }

  let result = baseResult;

  const { loadBaselineFingerprints, applyBaselineSuppression } = await import('../core/Baseline');
  const baselinedFingerprints = await loadBaselineFingerprints(
    project.path,
    baselinePath,
    readConfigFile,
  );
  if (baselinedFingerprints !== undefined && baselinedFingerprints.size > 0) {
    const suppression = applyBaselineSuppression(result, baselinedFingerprints);
    result = suppression.result;
    if (suppression.suppressedCount > 0) {
      console.log(
        chalk.gray(`Suppressed by baseline: ${suppression.suppressedCount.toString()} issue(s)`),
      );
    }
  }

  const falsePositivesPath = options.falsePositives ?? config.falsePositives?.path;
  const ingestedEntries =
    result.isPullRequestMode && options.pullRequestNumber !== undefined
      ? await ingestFalsePositiveMarksFromPr(project, options, falsePositivesPath)
      : [];
  const { loadFalsePositives, applyFalsePositiveSuppression } =
    await import('../core/FalsePositives');
  // The marks made on this PR are written to the working tree, which a PR gated by its base
  // does not read; add them explicitly (a duplicate fingerprint suppresses nothing extra).
  const falsePositiveEntries = [
    ...((await loadFalsePositives(project.path, falsePositivesPath, readConfigFile)) ?? []),
    ...ingestedEntries,
  ];
  if (falsePositiveEntries.length > 0) {
    const suppression = applyFalsePositiveSuppression(result, falsePositiveEntries);
    result = suppression.result;
    if (suppression.suppressedCount > 0) {
      console.log(
        chalk.gray(
          `Suppressed by false-positive marks: ${suppression.suppressedCount.toString()} issue(s)`,
        ),
      );
    }
  }

  const minConfidence = resolveMinConfidence(options, config);
  if (minConfidence !== undefined) {
    const { filterResultsByConfidence } = await import('../utils/confidenceFilter');
    const filtered = filterResultsByConfidence(result, minConfidence);
    result = filtered.result;
    if (filtered.suppressedCount > 0) {
      console.log(
        chalk.gray(
          `Suppressed by confidence gate (< ${minConfidence}): ${filtered.suppressedCount.toString()} issue(s)`,
        ),
      );
    }
  }

  if (options.levelFilter && options.levelFilter.length > 0) {
    result = filterResultsByLevel(result, options.levelFilter);
  }

  // Enrich issues with surrounding code context for HTML reports and GitHub PR comments
  const isGitHubPostingMode =
    options.report === 'github-inline-all' || options.report === 'github-inline-select';
  if (options.report === 'html' || isGitHubPostingMode) {
    const { enrichResultWithCodeContext } = await import('../utils/codeContextEnricher');
    result = await enrichResultWithCodeContext(result, (filePath) => context.readFile(filePath));
  }

  console.log(chalk.green(`\nAudit Complete for ${project.name}!`));
  console.log(chalk.bold(`Overall Score: ${result.overallScore.toString()}/100`));

  // Baseline suppression, the confidence gate, and level filtering all ran
  // after AuditRunner computed qualityDebt, so it must be recomputed here to
  // reflect only the issues the user still sees — otherwise the budget gate
  // could fail on debt from an issue simultaneously reported as suppressed.
  if (result.qualityDebt !== undefined) {
    result = { ...result, qualityDebt: computeQualityDebt(result.aspects, aspectCategoryMap) };
  }

  // Tech-debt-in-time/money: whole-codebase remediation estimate. Only meaningful
  // outside PR mode, where the results describe the full codebase rather than one diff.
  if (!result.isPullRequestMode) {
    result = {
      ...result,
      techDebt: estimateTechDebt(
        result.aspects,
        aspectCategoryMap,
        resolveTechDebtOptions(config, options),
      ),
    };
  }

  const budgetOverruns = findBudgetOverruns(result, config);

  const aspectFailures = evaluateAspectFailures(result, config, aspectCategoryMap);

  applyFailUnderThreshold(result, options);
  applyBudgetGate(budgetOverruns);
  applyAspectFailureGate(aspectFailures);
  await setPullRequestCommitStatus(
    result,
    project,
    allProjects.length,
    options,
    budgetOverruns,
    aspectFailures.blocking,
  );
  // A run in which no aspect produced a result has no score: publishing or recording its
  // placeholder 0 would replace a valid badge and show up as a regression in the history.
  const hasScore = !hasNoAuditResult(result);
  if (hasScore) {
    await writeBadgeFile(result, project, allProjects.length, options);
    await writeScorecardFile(result, project, allProjects.length, options);
    result = await applyPeerBenchmark(result, project, options);
    await sendWebhookNotifications(result, options);
  } else {
    console.warn(
      chalk.yellow(
        'No aspect produced a result, so there is no score: badge, scorecard, benchmark, notifications and score history are left untouched.',
      ),
    );
  }

  // Score history: record and compare with previous run (skip in PR mode)
  let scoreComparison: ScoreComparison | undefined;
  if (hasScore && options.history !== false && !result.isPullRequestMode) {
    try {
      const { recordAndCompare } = await import('../core/ScoreHistory');
      const historyDirectory = getReportsDirectory(project);
      scoreComparison = await recordAndCompare(historyDirectory, result);
      if (scoreComparison !== undefined) {
        const sign = (scoreComparison.overallDelta ?? 0) > 0 ? '+' : '';
        console.log(
          chalk.cyan(
            `Score trend: ${sign}${(scoreComparison.overallDelta ?? 0).toString()} points since last audit`,
          ) + formatTypeSafetyTrendLine(scoreComparison),
        );
        if (scoreComparison.isRegression) {
          console.log(
            chalk.red(
              `⚠️ Regression warning: Overall score dropped by ${Math.abs(scoreComparison.overallDelta ?? 0).toString()} points`,
            ),
          );
        }
      }
    } catch (error) {
      console.warn(chalk.yellow('Warning: Failed to record score history:'), error);
    }
  }

  logTechDebtSummary(result.techDebt, scoreComparison);

  const isGitHubInlineMode =
    options.report === 'github-inline-all' || options.report === 'github-inline-select';

  if (isGitHubInlineMode) {
    await postToGitHub(result, project, options, aiService);
    return;
  }

  const isAzureInlineMode =
    options.report === 'azure-inline-all' || options.report === 'azure-inline-select';

  if (isAzureInlineMode) {
    await postToAzureDevOps(result, project, options, aiService);
    return;
  }

  const isGitlabInlineMode =
    options.report === 'gitlab-inline-all' || options.report === 'gitlab-inline-select';

  if (isGitlabInlineMode) {
    await postToGitlab(result, project, options, aiService);
    return;
  }

  const isBitbucketInlineMode =
    options.report === 'bitbucket-inline-all' || options.report === 'bitbucket-inline-select';

  if (isBitbucketInlineMode) {
    await postToBitbucket(result, project, options, aiService);
    return;
  }

  const { content: reportContent, extension } = await generateReport(
    result,
    options.report,
    {
      htmlReporter,
      jsonReporter,
      promptReporter,
      reportGenerator,
      sarifReporter,
      pdfReporter,
    },
    config,
    aspectCategoryMap,
    scoreComparison,
    project.path,
    options.issuesOnly ?? false,
  );

  const outputFilename = getOutputFilename(options.output, project, allProjects.length, extension);
  const reportsDirectory = getReportsDirectory(project);

  const outputPath = await writeReportToFile(
    reportsDirectory,
    outputFilename,
    reportContent,
    project,
    addProjectToHistory,
    options,
  );

  if (outputPath && (await shouldRunAiReview(true, aiService, options)) && aiService) {
    try {
      await runAiReview(result, aiService, outputPath);
    } catch (error) {
      console.error(chalk.red('Failed to run AI report review:'), error);
    }
  }

  if (outputPath && (await shouldRunFixSuggestions(aiService, options)) && aiService) {
    try {
      await runFixSuggestions(result, aiService, project.path, outputPath, options, config);
    } catch (error) {
      console.error(chalk.red('Failed to generate fix suggestions:'), error);
    }
  }

  if (outputPath && (await shouldRunStakeholderSummary(aiService, options)) && aiService) {
    try {
      await runStakeholderSummary(result, aiService, outputPath);
    } catch (error) {
      console.error(chalk.red('Failed to generate stakeholder summary:'), error);
    }
  }
}
