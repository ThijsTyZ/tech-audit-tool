import chalk from 'chalk';

import { type CliOptions } from '../cli/options';
import { type ScoreComparison } from '../core/ScoreHistory';
import { formatCost, type TechDebtOptions } from '../core/TechDebt';
import {
  type AspectFailureMode,
  type AspectId,
  type AuditCategory,
  type AuditConfig,
  type AuditResult,
  type Confidence,
  type FailedAspect,
} from '../types';
import { describeCoverageGaps, isCoverageIncomplete } from '../utils/aiStructuredResponse';
import { allConfidenceLevels } from '../utils/confidenceFilter';

function isConfidence(value: string): value is Confidence {
  return (allConfidenceLevels as ReadonlyArray<string>).includes(value);
}

/**
 * Resolves the effective minimum-confidence gate from the CLI flag (which wins)
 * or config. Returns undefined when no gate applies — either nothing was
 * configured, the value was `low` (a no-op), or the CLI value was invalid.
 */
export function resolveMinConfidence(
  options: CliOptions,
  config: AuditConfig,
): Confidence | undefined {
  const raw = options.minConfidence?.trim() ?? config.gate?.minConfidence;
  if (raw === undefined || raw === '') return undefined;

  if (!isConfidence(raw)) {
    console.warn(
      chalk.yellow(
        `Warning: invalid --min-confidence value "${raw}"; expected one of ${allConfidenceLevels.join(', ')}.`,
      ),
    );
    return undefined;
  }

  return raw === 'low' ? undefined : raw;
}

/**
 * True when no aspect produced a result, because they failed, were skipped (for example a
 * project tool that is not installed) or none ran. Such a run has no score at all: its
 * `overallScore` of 0 is a placeholder, not a measurement, so it must not be gated on,
 * published (badge, scorecard, benchmark, notifications), written to the score history or
 * recorded as the baseline.
 */
export function hasNoAuditResult(result: AuditResult): boolean {
  return result.aspects.length === 0;
}

export function applyFailUnderThreshold(result: AuditResult, options: CliOptions): void {
  if (options.failUnder === undefined) return;
  // No aspect produced a result, so there is no score to hold against the threshold; the
  // aspect failure gate fails this run with its own message and exit code.
  if (hasNoAuditResult(result)) return;

  const threshold = Number(options.failUnder);
  if (Number.isNaN(threshold)) {
    console.warn(chalk.yellow(`Warning: invalid --fail-under value: ${options.failUnder}`));
    return;
  }

  if (result.overallScore < threshold) {
    process.exitCode = 1;
    console.error(
      chalk.red(
        `✗ Overall score ${result.overallScore.toString()} is below the --fail-under threshold of ${threshold.toString()}`,
      ),
    );
  }
}

/**
 * Merges tech-debt estimate inputs from CLI flags (highest precedence) and the
 * `techDebt` config section, leaving anything unset for `estimateTechDebt` to
 * fill with its defaults.
 */
export function resolveTechDebtOptions(config: AuditConfig, options: CliOptions): TechDebtOptions {
  const configTechDebt = config.techDebt;

  const flagHourlyRate = options.hourlyRate === undefined ? undefined : Number(options.hourlyRate);
  const hourlyRate =
    flagHourlyRate !== undefined && Number.isFinite(flagHourlyRate) && flagHourlyRate > 0
      ? flagHourlyRate
      : configTechDebt?.hourlyRate;

  const currency = options.debtCurrency ?? configTechDebt?.currency;

  return {
    ...(hourlyRate === undefined ? {} : { hourlyRate }),
    ...(currency === undefined ? {} : { currency }),
    ...(configTechDebt?.hoursBySeverity === undefined
      ? {}
      : { hoursBySeverity: configTechDebt.hoursBySeverity }),
  };
}

export function logTechDebtSummary(
  techDebt: AuditResult['techDebt'],
  scoreComparison: ScoreComparison | undefined,
): void {
  if (techDebt === undefined) return;

  let trend = '';
  if (scoreComparison?.techDebtHoursDelta !== undefined) {
    const delta = scoreComparison.techDebtHoursDelta;
    if (delta > 0) {
      trend = chalk.red(` (▲ ${delta.toString()}h since last audit)`);
    } else if (delta < 0) {
      trend = chalk.green(` (▼ ${Math.abs(delta).toString()}h since last audit)`);
    } else {
      trend = chalk.dim(' (unchanged since last audit)');
    }
  }

  console.log(
    chalk.cyan(
      `Estimated tech debt: ${techDebt.totalHours.toString()}h ≈ ${formatCost(techDebt.totalCost, techDebt.currency)} ` +
        `at ${formatCost(techDebt.hourlyRate, techDebt.currency)}/h`,
    ) + trend,
  );
}

export interface BudgetOverrun {
  readonly label: string;
  readonly debt: number;
  readonly budget: number;
}

/**
 * Reports which parts of the configured `gate.budget` a PR's quality debt has
 * exceeded, if any. Empty when there is no budget configured, no debt was
 * computed (i.e. not PR mode), or the PR is within budget.
 */
export function findBudgetOverruns(
  result: AuditResult,
  config: AuditConfig,
): ReadonlyArray<BudgetOverrun> {
  const budget = config.gate?.budget;
  const debt = result.qualityDebt;
  if (budget === undefined || debt === undefined) return [];

  const overruns: Array<BudgetOverrun> = [];

  if (budget.overall !== undefined && debt.overall > budget.overall) {
    overruns.push({ label: 'overall', debt: debt.overall, budget: budget.overall });
  }

  if (budget.categories !== undefined) {
    for (const [category, categoryBudget] of Object.entries(budget.categories)) {
      const categoryDebt = debt.byCategory[category as AuditCategory] ?? 0;
      if (categoryDebt > categoryBudget) {
        overruns.push({ label: category, debt: categoryDebt, budget: categoryBudget });
      }
    }
  }

  return overruns;
}

/**
 * Gates a PR on accumulated quality debt instead of (or alongside) a hard
 * score threshold: the PR may add up to `gate.budget.overall`/`.categories`
 * worth of weighted debt from in-diff issues before failing. A no-op outside
 * PR mode, since `result.qualityDebt` is only computed there.
 */
export function applyBudgetGate(budgetOverruns: ReadonlyArray<BudgetOverrun>): void {
  for (const overrun of budgetOverruns) {
    process.exitCode = 1;
    console.error(
      chalk.red(
        `✗ Quality debt for ${overrun.label} (${overrun.debt.toString()}) exceeds its budget of ${overrun.budget.toString()}`,
      ),
    );
  }
}

/**
 * Exit code of a run that failed only because aspects did not run (`gate.onAspectFailure`),
 * so CI can tell "the audit is incomplete" from exit code 1, "the code is below the bar".
 */
export const aspectFailureExitCode = 3;

const aspectFailureModes: ReadonlyArray<AspectFailureMode> = ['fail', 'warn', 'ignore'];

/**
 * An aspect the failure gate judges: one that failed to run, or one that ran with part of its
 * AI analysis missing (a skipped diff chunk or a truncated response, see `AiAnalysisCoverage`).
 */
export interface GatedAspect extends FailedAspect {
  /** True when the aspect produced a result, but part of its AI analysis is missing. */
  readonly isPartialAnalysis?: boolean;
}

export interface AspectFailureGateOutcome {
  /** Failed or incomplete aspects that fail the run. */
  readonly blocking: ReadonlyArray<GatedAspect>;
  /** Failed or incomplete aspects that are only reported on the console. */
  readonly warned: ReadonlyArray<GatedAspect>;
}

/** Aspects whose result is missing part of its AI analysis, in the gate's terms. */
function findPartialAnalyses(result: AuditResult): ReadonlyArray<GatedAspect> {
  return result.aspects
    .filter((aspect) => isCoverageIncomplete(aspect.aiCoverage))
    .map((aspect) => ({
      aspectId: aspect.aspectId,
      aspectName: aspect.aspectName,
      reason: describeCoverageGaps(aspect.aiCoverage) ?? 'partial AI analysis',
      isTimeout: false,
      isPartialAnalysis: true,
    }));
}

function resolveConfiguredAspectFailureMode(config: AuditConfig): AspectFailureMode | undefined {
  const configured: unknown = config.gate?.onAspectFailure;
  if (configured === undefined) return undefined;
  const mode = aspectFailureModes.find((candidate) => candidate === configured);
  if (mode === undefined) {
    console.warn(
      chalk.yellow(
        `Warning: invalid gate.onAspectFailure value ${JSON.stringify(configured)}; expected one of ${aspectFailureModes.join(', ')}. Using the default.`,
      ),
    );
  }
  return mode;
}

/**
 * Decides per failed aspect (`AuditResult.failedAspects`) whether it fails the run. A failed
 * aspect never lowers the score, so this gate is the only way it can stop a PR. Without
 * `gate.onAspectFailure`, a failed security aspect fails the run (a security check that did
 * not happen must not pass unnoticed) and any other failed aspect is a warning. When no
 * aspect produced a result at all, every failed aspect fails the run in every mode. An aspect
 * whose AI analysis is incomplete is judged like a failed one: its result looks complete,
 * while part of the change was never analysed.
 */
export function evaluateAspectFailures(
  result: AuditResult,
  config: AuditConfig,
  aspectCategories: ReadonlyMap<AspectId, AuditCategory>,
): AspectFailureGateOutcome {
  const failedAspects = result.failedAspects ?? [];
  // Nothing was audited at all: that can never pass, whatever the configured mode.
  if (failedAspects.length > 0 && hasNoAuditResult(result)) {
    return { blocking: failedAspects, warned: [] };
  }
  const gatedAspects: ReadonlyArray<GatedAspect> = [
    ...failedAspects,
    ...findPartialAnalyses(result),
  ];
  if (gatedAspects.length === 0) return { blocking: [], warned: [] };

  const configuredMode = resolveConfiguredAspectFailureMode(config);
  const blocking: Array<GatedAspect> = [];
  const warned: Array<GatedAspect> = [];
  for (const aspect of gatedAspects) {
    const defaultMode = aspectCategories.get(aspect.aspectId) === 'security' ? 'fail' : 'warn';
    const mode = configuredMode ?? defaultMode;
    if (mode === 'fail') blocking.push(aspect);
    if (mode === 'warn') warned.push(aspect);
  }
  return { blocking, warned };
}

/**
 * Applies the outcome of `evaluateAspectFailures`: names every aspect that did not run and
 * sets the distinct exit code, unless the run already failed on the code itself (exit code 1
 * of `--fail-under` or the quality budget takes precedence).
 */
export function applyAspectFailureGate(outcome: AspectFailureGateOutcome): void {
  for (const aspect of outcome.warned) {
    console.warn(
      chalk.yellow(
        aspect.isPartialAnalysis === true
          ? `⚠ Aspect "${aspect.aspectName}" has an incomplete AI analysis (${aspect.reason})`
          : `⚠ Aspect "${aspect.aspectName}" did not run (${aspect.reason}); it is not part of the score`,
      ),
    );
  }

  for (const aspect of outcome.blocking) {
    console.error(
      chalk.red(
        aspect.isPartialAnalysis === true
          ? `✗ Aspect "${aspect.aspectName}" has an incomplete AI analysis (${aspect.reason}); failing because of gate.onAspectFailure`
          : `✗ Aspect "${aspect.aspectName}" did not run (${aspect.reason}); failing because of gate.onAspectFailure`,
      ),
    );
  }
  if (outcome.blocking.length > 0 && (process.exitCode === undefined || process.exitCode === 0)) {
    process.exitCode = aspectFailureExitCode;
  }
}
