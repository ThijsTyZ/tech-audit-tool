#!/usr/bin/env node
import chalk from 'chalk';
import { Command } from 'commander';
import dotenv from 'dotenv';
import { appendFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { type CliOptions, selectAiProvider } from './shared';
import { loadEvalFixtures } from '../eval/evalCorpus';
import { type FixtureRunResult, runEvalCorpus } from '../eval/evalRunner';
import {
  type AspectMetrics,
  type EvalAiRunInfo,
  type EvalBaseline,
  type UnmatchedIssue,
  buildBaseline,
  computeMetrics,
  defaultLineTolerance,
  findImprovements,
  findRegressions,
  formatMetricsMarkdown,
  formatMetricsTable,
  mergeAspectCounts,
  parseBaseline,
} from '../eval/evalScoring';
import {
  type PromptVersionDelta,
  collectPromptVersions,
  comparePromptVersions,
  formatPromptVersionDeltas,
  formatPromptVersionDeltasMarkdown,
} from '../eval/promptVersionDelta';
import { type AiService } from '../services/AiService';
import { type AspectId } from '../types';
import { toolVersion } from '../version';

dotenv.config({ quiet: true });

interface EvalCliOptions extends CliOptions {
  readonly fixtures: string;
  readonly baseline?: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --update-baseline flag
  readonly updateBaseline?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --ai flag
  readonly ai?: boolean;
  readonly aspect?: ReadonlyArray<string>;
  readonly fixture?: ReadonlyArray<string>;
  readonly lineTolerance: string;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --json flag
  readonly json?: boolean;
  // eslint-disable-next-line @typescript-eslint/naming-convention -- Maps to Commander's --verbose flag
  readonly verbose?: boolean;
}

function defaultBaselinePath(fixturesDirectory: string, isAiMode: boolean): string {
  return path.join(
    path.dirname(fixturesDirectory),
    isAiMode ? 'baseline.ai.json' : 'baseline.json',
  );
}

async function readBaseline(filePath: string): Promise<EvalBaseline | undefined> {
  let raw: string;
  try {
    raw = await readFile(filePath, 'utf8');
  } catch {
    return undefined;
  }
  const baseline = parseBaseline(JSON.parse(raw) as unknown);
  if (baseline === undefined) throw new Error(`Malformed eval baseline: ${filePath}`);
  return baseline;
}

function parseLineTolerance(value: string): number {
  const tolerance = Number(value);
  if (!Number.isInteger(tolerance) || tolerance < 0) {
    throw new Error(`--line-tolerance must be a non-negative integer, got "${value}"`);
  }
  return tolerance;
}

function formatUnmatched(issue: UnmatchedIssue): string {
  const line = issue.line === undefined ? '' : `:${issue.line.toString()}`;
  const location = issue.file === undefined ? '' : ` ${issue.file}${line}`;
  return `  [${issue.fixture}] ${issue.aspect}${location} — ${issue.message}`;
}

function printMismatches(results: ReadonlyArray<FixtureRunResult>): void {
  const falsePositives = results.flatMap((result) => result.falsePositives);
  const falseNegatives = results.flatMap((result) => result.falseNegatives);
  if (falsePositives.length > 0) {
    console.log(chalk.yellow('\nFalse positives (reported, not annotated):'));
    for (const issue of falsePositives) console.log(formatUnmatched(issue));
  }
  if (falseNegatives.length > 0) {
    console.log(chalk.yellow('\nFalse negatives (annotated, not reported):'));
    for (const issue of falseNegatives) console.log(formatUnmatched(issue));
  }
}

/**
 * Appends the metrics table to the GitHub Actions job summary when running in Actions
 * (`GITHUB_STEP_SUMMARY` is set), so the per-aspect numbers show up on the run page.
 */
async function writeJobSummary(
  metrics: ReadonlyMap<AspectId, AspectMetrics>,
  isAiMode: boolean,
  promptDeltas: ReadonlyArray<PromptVersionDelta>,
): Promise<void> {
  const summaryPath = process.env['GITHUB_STEP_SUMMARY'];
  if (summaryPath === undefined || summaryPath === '') return;
  const cleanRuns = [...metrics.values()].reduce((sum, metric) => sum + metric.cleanRuns, 0);
  const cleanFalsePositives = [...metrics.values()].reduce(
    (sum, metric) => sum + metric.cleanFalsePositives,
    0,
  );
  const lines = [
    `## Eval corpus (${isAiMode ? 'AI' : 'static'} mode)`,
    '',
    `${metrics.size.toString()} aspect(s) evaluated. Clean FP: false positives on clean projects / clean projects the aspect ran on (${cleanFalsePositives.toString()} over ${cleanRuns.toString()} runs in total). \`@pr\`: PR-mode scenarios.`,
    '',
    formatMetricsMarkdown(metrics),
    '',
    ...(promptDeltas.length === 0
      ? []
      : [
          '### Prompt versions vs. baseline',
          '',
          formatPromptVersionDeltasMarkdown(promptDeltas),
          '',
        ]),
  ];
  await appendFile(summaryPath, `${lines.join('\n')}\n`, 'utf8');
}

async function resolveAiService(options: EvalCliOptions): Promise<AiService | undefined> {
  if (options.ai !== true) return undefined;
  const aiService = await selectAiProvider(options);
  if (aiService === undefined) throw new Error('--ai requires a configured AI provider.');
  return aiService;
}

function compareWithBaseline(
  baseline: EvalBaseline | undefined,
  baselinePath: string,
  metrics: ReadonlyMap<AspectId, AspectMetrics>,
  isAspectSubset: boolean,
  log: (message: string) => void,
): void {
  if (baseline === undefined) {
    log(
      chalk.yellow(`\nNo baseline at ${baselinePath}; run with --update-baseline to create one.`),
    );
    return;
  }

  // An --aspect run only covers some aspects, so compare just those.
  const comparedBaseline: EvalBaseline = isAspectSubset
    ? {
        ...baseline,
        aspects: Object.fromEntries(
          Object.entries(baseline.aspects).filter(([aspect]) => metrics.has(aspect as AspectId)),
        ),
      }
    : baseline;
  const regressions = findRegressions(comparedBaseline, metrics);
  if (regressions.length > 0) {
    log(chalk.red(`\n${regressions.length.toString()} regression(s) vs. baseline:`));
    for (const regression of regressions) {
      log(chalk.red(`  ${regression.aspect}: ${regression.reason}`));
    }
    process.exitCode = 1;
    return;
  }

  const improvements = findImprovements(comparedBaseline, metrics);
  log(chalk.green('\nNo regressions vs. baseline.'));
  if (improvements.length > 0) {
    log(
      chalk.cyan(
        `Improved: ${improvements.join(', ')}. Run with --update-baseline to lock in the gain.`,
      ),
    );
  }
}

/** The prompt versions and answering models of an AI-mode run, merged over all fixtures. */
function collectAiRunInfo(
  results: ReadonlyArray<FixtureRunResult>,
  metrics: ReadonlyMap<AspectId, AspectMetrics>,
): EvalAiRunInfo {
  const modelsByAspect = new Map<string, Set<string>>();
  for (const result of results) {
    for (const [aspect, models] of result.modelsByAspect ?? []) {
      const merged = modelsByAspect.get(aspect) ?? new Set<string>();
      for (const model of models) merged.add(model);
      modelsByAspect.set(aspect, merged);
    }
  }
  return {
    promptVersions: collectPromptVersions(metrics.keys()),
    models: Object.fromEntries(
      [...modelsByAspect]
        .toSorted(([first], [second]) => first.localeCompare(second))
        .map(([aspect, models]) => [
          aspect,
          [...models].toSorted((first, second) => first.localeCompare(second)),
        ]),
    ),
  };
}

/** Prints how each versioned AI aspect moved since the baseline, per prompt version. */
function reportPromptVersionDeltas(
  deltas: ReadonlyArray<PromptVersionDelta>,
  log: (message: string) => void,
): void {
  if (deltas.length === 0) return;
  log(`\nPrompt versions vs. baseline:\n${formatPromptVersionDeltas(deltas)}`);
  if (deltas.some((delta) => !delta.isComparable)) {
    log(
      chalk.yellow(
        'A different (or unrecorded) model answered than in the baseline: those deltas do not measure the prompt alone.',
      ),
    );
  }
}

async function runEval(options: EvalCliOptions): Promise<void> {
  const isJsonOutput = options.json === true;
  const log = (message: string): void => {
    // Keep stdout clean for machine-readable output.
    if (isJsonOutput) console.error(message);
    else console.log(message);
  };

  const fixturesDirectory = path.resolve(process.cwd(), options.fixtures);
  const isAiMode = options.ai === true;
  const baselinePath =
    options.baseline === undefined
      ? defaultBaselinePath(fixturesDirectory, isAiMode)
      : path.resolve(process.cwd(), options.baseline);
  const lineTolerance = parseLineTolerance(options.lineTolerance);
  const fixtureFilter = options.fixture === undefined ? undefined : new Set(options.fixture);
  const aspectFilter = options.aspect === undefined ? undefined : new Set(options.aspect);
  if (
    options.updateBaseline === true &&
    (fixtureFilter !== undefined || aspectFilter !== undefined)
  ) {
    throw new Error('--update-baseline cannot be combined with --fixture or --aspect.');
  }

  const aiService = await resolveAiService(options);
  const allFixtures = await loadEvalFixtures(fixturesDirectory);
  const fixtures = allFixtures.filter(
    (fixture) => fixtureFilter === undefined || fixtureFilter.has(fixture.name),
  );
  log(
    chalk.blue(
      `Evaluating ${fixtures.length.toString()} fixture(s) in ${isAiMode ? 'AI' : 'static (no-AI)'} mode…`,
    ),
  );

  const results = await runEvalCorpus(fixtures, {
    ...(aiService === undefined ? {} : { aiService }),
    ...(aspectFilter === undefined ? {} : { aspectFilter }),
    lineTolerance,
  });
  const merged = mergeAspectCounts(results.map((result) => result.countsByAspect));
  const metrics = new Map<AspectId, AspectMetrics>(
    [...merged.entries()].map(([aspect, counts]) => [aspect, computeMetrics(counts)]),
  );
  const current = isAiMode
    ? buildBaseline('ai', metrics, collectAiRunInfo(results, metrics))
    : buildBaseline('static', metrics);
  const baseline = await readBaseline(baselinePath);
  // Over a --fixture subset the metrics are not comparable with the full-corpus baseline.
  const promptDeltas =
    baseline === undefined || fixtureFilter !== undefined
      ? []
      : comparePromptVersions(baseline, current);

  if (isJsonOutput) {
    console.log(JSON.stringify({ ...current, fixtures: results.map((result) => result.fixture) }));
  } else {
    console.log(`\n${formatMetricsTable(metrics)}`);
    if (options.verbose === true) printMismatches(results);
  }
  reportPromptVersionDeltas(promptDeltas, log);
  await writeJobSummary(metrics, isAiMode, promptDeltas);

  if (options.updateBaseline === true) {
    await mkdir(path.dirname(baselinePath), { recursive: true });
    await writeFile(baselinePath, `${JSON.stringify(current, undefined, 2)}\n`, 'utf8');
    log(chalk.green(`\nBaseline written to ${path.relative(process.cwd(), baselinePath)}.`));
    return;
  }

  if (fixtureFilter !== undefined) {
    // Metrics over a subset of fixtures are not comparable with the full-corpus baseline.
    log(chalk.yellow('\nBaseline comparison skipped for a --fixture run.'));
    return;
  }
  compareWithBaseline(baseline, baselinePath, metrics, aspectFilter !== undefined, log);
  if (process.exitCode === 1 && options.verbose !== true && !isJsonOutput) {
    log('Re-run with --verbose to list mismatches.');
  }
}

function collect(value: string, previous: ReadonlyArray<string> = []): ReadonlyArray<string> {
  return [...previous, value];
}

const program = new Command();

program
  .name('tech-audit-eval')
  .description(
    'Measure per-aspect precision/recall against the annotated ground-truth fixture corpus',
  )
  .version(toolVersion)
  .option('--fixtures <dir>', 'Fixture corpus directory', 'eval/fixtures')
  .option(
    '--baseline <file>',
    'Baseline file (defaults to baseline.json, or baseline.ai.json with --ai, next to the corpus)',
  )
  .option('--update-baseline', 'Write the current metrics as the new baseline')
  .option('--ai', 'Opt in to AI mode (evaluates AI-enhanced aspects and prompts)')
  .option('--no-ai', 'Static, deterministic mode (default)')
  .option('--aspect <id>', 'Only evaluate this aspect (repeatable)', collect)
  .option('--fixture <name>', 'Only evaluate this fixture (repeatable)', collect)
  .option(
    '--line-tolerance <n>',
    'Lines a reported issue may be off from its annotation',
    defaultLineTolerance.toString(),
  )
  .option('--json', 'Print the metrics as JSON')
  .option('--verbose', 'List every false positive and false negative')
  .option('--anthropic-key <key>', 'Anthropic API Key')
  .option('--openai-key <key>', 'OpenAI API Key')
  .option('--grok-key <key>', 'xAI API Key for Grok')
  .option('--gemini-key <key>', 'Google API Key for Gemini')
  .option('--openai-compatible-key <key>', 'API key for an OpenAI-compatible endpoint')
  .option('--azure-openai-key <key>', 'Azure OpenAI API key')
  .option(
    '--provider <provider>',
    'AI Provider (anthropic, openai, grok, gemini, azure-openai, openai-compatible, or ollama)',
  )
  .action(async (options: EvalCliOptions): Promise<void> => {
    try {
      await runEval(options);
    } catch (error: unknown) {
      console.error(chalk.red('Eval failed:'), error instanceof Error ? error.message : error);
      process.exitCode = 1;
    }
  });

program.parse();
