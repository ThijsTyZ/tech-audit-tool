import { pullRequestMetricsSuffix } from './evalRunner';
import { type EvalBaseline } from './evalScoring';
import { aiPromptVersionOf } from '../prompts/promptVersions';

/** How one AI aspect's metrics moved between the baseline and this run. */
export interface PromptVersionDelta {
  /** The metrics key: an aspect id, with `@pr` for a PR-mode scenario. */
  readonly aspect: string;
  /** Undefined when the baseline has no prompt version for the aspect (an older baseline). */
  readonly baselineVersion: number | undefined;
  readonly currentVersion: number;
  /** Undefined when the baseline has no metrics for the aspect. */
  readonly precisionDelta: number | undefined;
  readonly recallDelta: number | undefined;
  readonly f1Delta: number | undefined;
  readonly baselineModels: ReadonlyArray<string>;
  readonly currentModels: ReadonlyArray<string>;
  /**
   * Whether one and the same model answered every call on both sides. A delta between prompt
   * versions only says something about the prompt when the model is the same; with several
   * models on a side, the recorded sets cannot tell which model answered which fixture.
   */
  readonly isComparable: boolean;
}

function aspectIdOf(metricsKey: string): string {
  return metricsKey.endsWith(pullRequestMetricsSuffix)
    ? metricsKey.slice(0, -pullRequestMetricsSuffix.length)
    : metricsKey;
}

/** The current prompt version of every metrics key that belongs to a versioned AI aspect. */
export function collectPromptVersions(
  metricsKeys: Iterable<string>,
): Readonly<Record<string, number>> {
  const versions: Record<string, number> = {};
  for (const key of [...metricsKeys].toSorted((first, second) => first.localeCompare(second))) {
    const version = aiPromptVersionOf(aspectIdOf(key));
    if (version !== undefined) versions[key] = version;
  }
  return versions;
}

/**
 * The models are recorded per aspect, not per fixture or call, so only a single model on both
 * sides proves that the same model answered everything; mixed models are never comparable.
 */
function haveSameSingleModel(first: ReadonlyArray<string>, second: ReadonlyArray<string>): boolean {
  return first.length === 1 && second.length === 1 && first[0] === second[0];
}

/**
 * Compares every versioned AI aspect of `current` with `baseline`: its prompt version on both
 * sides, how precision, recall and F1 moved, and whether the same model answered, which a
 * meaningful comparison between prompt versions needs.
 */
export function comparePromptVersions(
  baseline: EvalBaseline,
  current: EvalBaseline,
): ReadonlyArray<PromptVersionDelta> {
  return Object.entries(current.promptVersions ?? {})
    .toSorted(([first], [second]) => first.localeCompare(second))
    .flatMap(([aspect, currentVersion]): ReadonlyArray<PromptVersionDelta> => {
      const currentMetrics = current.aspects[aspect];
      if (currentMetrics === undefined) return [];
      const previous = baseline.aspects[aspect];
      const baselineModels = baseline.models?.[aspect] ?? [];
      const currentModels = current.models?.[aspect] ?? [];
      return [
        {
          aspect,
          baselineVersion: baseline.promptVersions?.[aspect],
          currentVersion,
          precisionDelta:
            previous === undefined ? undefined : currentMetrics.precision - previous.precision,
          recallDelta: previous === undefined ? undefined : currentMetrics.recall - previous.recall,
          f1Delta: previous === undefined ? undefined : currentMetrics.f1 - previous.f1,
          baselineModels,
          currentModels,
          isComparable: haveSameSingleModel(baselineModels, currentModels),
        },
      ];
    });
}

function formatDelta(delta: number | undefined): string {
  if (delta === undefined) return '-';
  // Rounding first keeps a tiny float error from printing as "-0.00".
  const rounded = Math.round(delta * 100) / 100;
  if (rounded === 0) return '0.00';
  return rounded > 0 ? `+${rounded.toFixed(2)}` : rounded.toFixed(2);
}

function formatVersion(delta: PromptVersionDelta): string {
  const current = `v${delta.currentVersion.toString()}`;
  if (delta.baselineVersion === undefined) return `? → ${current}`;
  if (delta.baselineVersion === delta.currentVersion) return current;
  return `v${delta.baselineVersion.toString()} → ${current}`;
}

function formatModels(models: ReadonlyArray<string>): string {
  return models.length === 0 ? 'unknown' : models.join(', ');
}

function formatModelNote(delta: PromptVersionDelta): string {
  if (delta.isComparable) return formatModels(delta.currentModels);
  return `${formatModels(delta.baselineModels)} → ${formatModels(delta.currentModels)} (not comparable)`;
}

const deltaTableHeader: ReadonlyArray<string> = [
  'Aspect',
  'Prompt',
  'Precision Δ',
  'Recall Δ',
  'F1 Δ',
  'Model',
];

function deltaTableRows(
  deltas: ReadonlyArray<PromptVersionDelta>,
): ReadonlyArray<ReadonlyArray<string>> {
  return deltas.map((delta) => [
    delta.aspect,
    formatVersion(delta),
    formatDelta(delta.precisionDelta),
    formatDelta(delta.recallDelta),
    formatDelta(delta.f1Delta),
    formatModelNote(delta),
  ]);
}

/** Renders the per-aspect deltas as a fixed-width text table. */
export function formatPromptVersionDeltas(deltas: ReadonlyArray<PromptVersionDelta>): string {
  const rows = deltaTableRows(deltas);
  const widths = deltaTableHeader.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)),
  );
  const renderRow = (cells: ReadonlyArray<string>): string =>
    cells
      .map((cell, column) => cell.padEnd(widths[column] ?? 0))
      .join('  ')
      .trimEnd();
  const separator = widths.map((width) => '-'.repeat(width)).join('  ');
  return [renderRow(deltaTableHeader), separator, ...rows.map((row) => renderRow(row))].join('\n');
}

/** Renders the per-aspect deltas as a GitHub-flavoured Markdown table (CI job summary, PRs). */
export function formatPromptVersionDeltasMarkdown(
  deltas: ReadonlyArray<PromptVersionDelta>,
): string {
  const renderRow = (cells: ReadonlyArray<string>): string => `| ${cells.join(' | ')} |`;
  return [
    renderRow(deltaTableHeader),
    renderRow(deltaTableHeader.map((_title, column) => (column === 0 ? ':---' : '---'))),
    ...deltaTableRows(deltas).map((row) => renderRow([`\`${row[0] ?? ''}\``, ...row.slice(1)])),
  ].join('\n');
}
