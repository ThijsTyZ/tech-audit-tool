import { type ExpectedIssue } from './evalCorpus';
import { type IssueClassification } from '../core/DiffAwareness';
import { type AspectId, type AuditIssue } from '../types';

/** Default number of lines a reported issue may be off from its annotation and still match. */
export const defaultLineTolerance = 2;

/** Tolerance for floating-point metric comparisons against the baseline. */
const metricEpsilon = 1e-9;
const metricDecimals = 4;

export interface AspectCounts {
  readonly truePositives: number;
  readonly falsePositives: number;
  readonly falseNegatives: number;
  /** Matched issues whose reported severity differs from the annotated one (informational). */
  readonly severityMismatches: number;
  /** Reported issues flagging that the aspect itself failed to run. */
  readonly executionFailures: number;
  /** Clean fixtures (no annotated issues at all) this aspect ran on. */
  readonly cleanRuns: number;
  /** False positives on those clean fixtures: the aspect's false-positive rate on good code. */
  readonly cleanFalsePositives: number;
}

export interface AspectMetrics extends AspectCounts {
  readonly precision: number;
  readonly recall: number;
  readonly f1: number;
}

export interface UnmatchedIssue {
  readonly fixture: string;
  readonly aspect: AspectId;
  readonly file?: string;
  readonly line?: number;
  readonly message: string;
}

export interface FixtureMatchResult {
  readonly countsByAspect: ReadonlyMap<AspectId, AspectCounts>;
  readonly falsePositives: ReadonlyArray<UnmatchedIssue>;
  readonly falseNegatives: ReadonlyArray<UnmatchedIssue>;
}

export interface ReportedIssue {
  readonly aspect: AspectId;
  readonly issue: AuditIssue;
  /** PR-mode scenarios only: where the finding sits relative to the PR diff. */
  readonly classification?: IssueClassification;
}

export interface EvalBaseline {
  readonly mode: 'static' | 'ai';
  readonly aspects: Readonly<Record<string, AspectMetrics>>;
  /** AI mode: the prompt version each AI aspect ran with, keyed like `aspects`. */
  readonly promptVersions?: Readonly<Record<string, number>>;
  /** AI mode: the models that answered each aspect's calls, keyed like `aspects`. */
  readonly models?: Readonly<Record<string, ReadonlyArray<string>>>;
}

/** What an AI-mode run records next to the metrics, so prompt versions can be compared. */
export interface EvalAiRunInfo {
  readonly promptVersions: Readonly<Record<string, number>>;
  readonly models: Readonly<Record<string, ReadonlyArray<string>>>;
}

export interface EvalRegression {
  readonly aspect: string;
  readonly reason: string;
}

const emptyCounts: AspectCounts = {
  truePositives: 0,
  falsePositives: 0,
  falseNegatives: 0,
  severityMismatches: 0,
  executionFailures: 0,
  cleanRuns: 0,
  cleanFalsePositives: 0,
};

function addCounts(left: AspectCounts, right: Partial<AspectCounts>): AspectCounts {
  return {
    truePositives: left.truePositives + (right.truePositives ?? 0),
    falsePositives: left.falsePositives + (right.falsePositives ?? 0),
    falseNegatives: left.falseNegatives + (right.falseNegatives ?? 0),
    severityMismatches: left.severityMismatches + (right.severityMismatches ?? 0),
    executionFailures: left.executionFailures + (right.executionFailures ?? 0),
    cleanRuns: left.cleanRuns + (right.cleanRuns ?? 0),
    cleanFalsePositives: left.cleanFalsePositives + (right.cleanFalsePositives ?? 0),
  };
}

/**
 * Returns the line distance when `issue` satisfies every criterion of `expected`,
 * or `undefined` when it does not match. The distance lets the matcher prefer
 * the closest candidate when several reported issues qualify.
 */
function matchDistance(
  expected: ExpectedIssue,
  reported: ReportedIssue,
  lineTolerance: number,
): number | undefined {
  const { issue } = reported;
  if (expected.diff !== undefined && reported.classification !== expected.diff) {
    return undefined;
  }
  if (expected.file !== undefined && issue.filePath?.replaceAll('\\', '/') !== expected.file) {
    return undefined;
  }
  if (
    expected.messageIncludes !== undefined &&
    !issue.message.toLowerCase().includes(expected.messageIncludes.toLowerCase())
  ) {
    return undefined;
  }
  if (expected.line === undefined) return 0;
  if (issue.line === undefined) return undefined;
  const distance = Math.abs(issue.line - expected.line);
  return distance <= lineTolerance ? distance : undefined;
}

function toUnmatched(fixture: string, aspect: AspectId, issue: AuditIssue): UnmatchedIssue {
  return {
    fixture,
    aspect,
    ...(issue.filePath === undefined ? {} : { file: issue.filePath }),
    ...(issue.line === undefined ? {} : { line: issue.line }),
    message: issue.message,
  };
}

function describeExpected(expected: ExpectedIssue): string {
  return expected.note ?? expected.messageIncludes ?? 'annotated issue';
}

/**
 * Pairs annotations with reported issues one-to-one, maximizing the number of
 * pairs (Kuhn's augmenting-path bipartite matching) so the result does not
 * depend on annotation order: a greedy "closest first" choice can strand an
 * annotation whose only candidate was taken by a neighbour. Line distance is a
 * secondary preference: each annotation tries its closest candidates first.
 * Returns a map from annotation index to reported-issue index.
 */
function assignMatches(
  expectedIssues: ReadonlyArray<ExpectedIssue>,
  findings: ReadonlyArray<ReportedIssue>,
  lineTolerance: number,
): ReadonlyMap<number, number> {
  const candidates = expectedIssues.map((expected) =>
    findings
      .flatMap((reported, index) => {
        if (reported.aspect !== expected.aspect) return [];
        const distance = matchDistance(expected, reported, lineTolerance);
        return distance === undefined ? [] : [{ index, distance }];
      })
      .toSorted((left, right) => left.distance - right.distance || left.index - right.index)
      .map((candidate) => candidate.index),
  );

  const expectedByFinding = new Map<number, number>();
  const tryAssign = (expectedIndex: number, visited: Set<number>): boolean => {
    for (const findingIndex of candidates[expectedIndex] ?? []) {
      if (visited.has(findingIndex)) continue;
      visited.add(findingIndex);
      const holder = expectedByFinding.get(findingIndex);
      if (holder === undefined || tryAssign(holder, visited)) {
        expectedByFinding.set(findingIndex, expectedIndex);
        return true;
      }
    }
    return false;
  };
  for (const expectedIndex of expectedIssues.keys()) tryAssign(expectedIndex, new Set());

  return new Map(
    [...expectedByFinding].map(([findingIndex, expectedIndex]) => [expectedIndex, findingIndex]),
  );
}

/**
 * Matches the issues the aspects reported on one fixture against its
 * annotations, one-to-one with the maximum number of matches (see
 * `assignMatches`). Unconsumed reports are false positives, unmatched
 * annotations false negatives. Execution failures are counted separately and
 * never treated as findings. On a clean fixture (one that annotates no issues
 * at all) every finding is also counted as a clean false positive.
 */
export function matchFixtureIssues(
  fixture: string,
  aspects: ReadonlyArray<AspectId>,
  expectedIssues: ReadonlyArray<ExpectedIssue>,
  reportedIssues: ReadonlyArray<ReportedIssue>,
  lineTolerance: number = defaultLineTolerance,
  isCleanFixture = false,
): FixtureMatchResult {
  const initialCounts: AspectCounts = { ...emptyCounts, cleanRuns: isCleanFixture ? 1 : 0 };
  const counts = new Map<AspectId, AspectCounts>(aspects.map((aspect) => [aspect, initialCounts]));
  const bump = (aspect: AspectId, delta: Partial<AspectCounts>): void => {
    counts.set(aspect, addCounts(counts.get(aspect) ?? emptyCounts, delta));
  };

  const findings: Array<ReportedIssue> = [];
  for (const reported of reportedIssues) {
    if (reported.issue.isExecutionFailure === true) bump(reported.aspect, { executionFailures: 1 });
    else findings.push(reported);
  }

  const assignment = assignMatches(expectedIssues, findings, lineTolerance);
  const consumed = new Set(assignment.values());
  const falseNegatives: Array<UnmatchedIssue> = [];

  for (const [expectedIndex, expected] of expectedIssues.entries()) {
    const findingIndex = assignment.get(expectedIndex);
    const matched = findingIndex === undefined ? undefined : findings[findingIndex];
    if (matched === undefined) {
      bump(expected.aspect, { falseNegatives: 1 });
      falseNegatives.push({
        fixture,
        aspect: expected.aspect,
        ...(expected.file === undefined ? {} : { file: expected.file }),
        ...(expected.line === undefined ? {} : { line: expected.line }),
        message: describeExpected(expected),
      });
      continue;
    }

    const isSeverityMismatch =
      expected.severity !== undefined && expected.severity !== matched.issue.severity;
    bump(expected.aspect, { truePositives: 1, severityMismatches: isSeverityMismatch ? 1 : 0 });
  }

  const falsePositives: Array<UnmatchedIssue> = [];
  for (const [index, reported] of findings.entries()) {
    if (consumed.has(index)) continue;
    bump(reported.aspect, { falsePositives: 1, cleanFalsePositives: isCleanFixture ? 1 : 0 });
    falsePositives.push(toUnmatched(fixture, reported.aspect, reported.issue));
  }

  return { countsByAspect: counts, falsePositives, falseNegatives };
}

/** Sums per-aspect counts across fixtures. */
export function mergeAspectCounts(
  results: ReadonlyArray<ReadonlyMap<AspectId, AspectCounts>>,
): ReadonlyMap<AspectId, AspectCounts> {
  const merged = new Map<AspectId, AspectCounts>();
  for (const result of results) {
    for (const [aspect, counts] of result) {
      merged.set(aspect, addCounts(merged.get(aspect) ?? emptyCounts, counts));
    }
  }
  return merged;
}

function roundMetric(value: number): number {
  const factor = 10 ** metricDecimals;
  return Math.round(value * factor) / factor;
}

/**
 * Precision/recall/F1 for an aspect. With nothing reported, precision is 1
 * (no wrong claims); with nothing expected, recall is 1 (nothing missed).
 */
export function computeMetrics(counts: AspectCounts): AspectMetrics {
  const reported = counts.truePositives + counts.falsePositives;
  const expected = counts.truePositives + counts.falseNegatives;
  const precision = reported === 0 ? 1 : counts.truePositives / reported;
  const recall = expected === 0 ? 1 : counts.truePositives / expected;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    ...counts,
    precision: roundMetric(precision),
    recall: roundMetric(recall),
    f1: roundMetric(f1),
  };
}

export function buildBaseline(
  mode: EvalBaseline['mode'],
  metricsByAspect: ReadonlyMap<AspectId, AspectMetrics>,
  aiRunInfo?: EvalAiRunInfo,
): EvalBaseline {
  const aspects: Record<string, AspectMetrics> = {};
  for (const aspect of [...metricsByAspect.keys()].toSorted((a, b) => a.localeCompare(b))) {
    const metrics = metricsByAspect.get(aspect);
    if (metrics !== undefined) aspects[aspect] = metrics;
  }
  return aiRunInfo === undefined ? { mode, aspects } : { mode, aspects, ...aiRunInfo };
}

function isRecordOf(value: unknown, isEntry: (entry: unknown) => boolean): boolean {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((entry) => isEntry(entry))
  );
}

function isStringArray(value: unknown): boolean {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string');
}

/**
 * Lists every aspect whose precision or recall dropped below the baseline,
 * that newly fails to run, or that the baseline covers but the run did not.
 * Aspects new to this run are not regressions.
 */
export function findRegressions(
  baseline: EvalBaseline,
  metricsByAspect: ReadonlyMap<AspectId, AspectMetrics>,
): ReadonlyArray<EvalRegression> {
  const regressions: Array<EvalRegression> = [];
  for (const [aspect, previous] of Object.entries(baseline.aspects)) {
    const current = metricsByAspect.get(aspect as AspectId);
    if (current === undefined) {
      regressions.push({ aspect, reason: 'missing from this run' });
      continue;
    }
    if (current.precision < previous.precision - metricEpsilon) {
      regressions.push({
        aspect,
        reason: `precision ${previous.precision.toFixed(2)} → ${current.precision.toFixed(2)}`,
      });
    }
    if (current.recall < previous.recall - metricEpsilon) {
      regressions.push({
        aspect,
        reason: `recall ${previous.recall.toFixed(2)} → ${current.recall.toFixed(2)}`,
      });
    }
    if (current.executionFailures > previous.executionFailures) {
      regressions.push({
        aspect,
        reason: `execution failures ${previous.executionFailures.toString()} → ${current.executionFailures.toString()}`,
      });
    }
  }
  return regressions;
}

/** Aspects whose precision or recall rose above the baseline, so the baseline can be refreshed. */
export function findImprovements(
  baseline: EvalBaseline,
  metricsByAspect: ReadonlyMap<AspectId, AspectMetrics>,
): ReadonlyArray<string> {
  return [...metricsByAspect.entries()]
    .filter(([aspect, current]) => {
      const previous = baseline.aspects[aspect];
      return (
        previous === undefined ||
        current.precision > previous.precision + metricEpsilon ||
        current.recall > previous.recall + metricEpsilon
      );
    })
    .map(([aspect]) => aspect);
}

/** Validates a parsed baseline file, returning `undefined` when it is malformed. */
export function parseBaseline(value: unknown): EvalBaseline | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const { mode, aspects } = value as { readonly mode?: unknown; readonly aspects?: unknown };
  if ((mode !== 'static' && mode !== 'ai') || typeof aspects !== 'object' || aspects === null) {
    return undefined;
  }
  const isValid = Object.values(aspects).every(
    (metrics: unknown) =>
      typeof metrics === 'object' &&
      metrics !== null &&
      ['precision', 'recall', 'executionFailures'].every(
        (key) => typeof (metrics as Readonly<Record<string, unknown>>)[key] === 'number',
      ),
  );
  if (!isValid) return undefined;
  // Baselines written before prompt versioning have neither field; they still parse.
  const { promptVersions, models } = value as {
    readonly promptVersions?: unknown;
    readonly models?: unknown;
  };
  const hasPromptVersions = isRecordOf(promptVersions, (entry) => typeof entry === 'number');
  const hasModels = isRecordOf(models, isStringArray);
  return {
    mode,
    aspects: aspects as EvalBaseline['aspects'],
    ...(hasPromptVersions
      ? { promptVersions: promptVersions as NonNullable<EvalBaseline['promptVersions']> }
      : {}),
    ...(hasModels ? { models: models as NonNullable<EvalBaseline['models']> } : {}),
  };
}

function formatRatio(value: number): string {
  return value.toFixed(2);
}

const metricsTableHeader: ReadonlyArray<string> = [
  'Aspect',
  'TP',
  'FP',
  'FN',
  'Precision',
  'Recall',
  'F1',
  'Sev≠',
  'Err',
  'Clean FP',
];

/** False positives per clean fixture the aspect ran on, e.g. `1/3`; `-` without clean runs. */
function formatCleanFalsePositives(metrics: AspectMetrics): string {
  return metrics.cleanRuns === 0
    ? '-'
    : `${metrics.cleanFalsePositives.toString()}/${metrics.cleanRuns.toString()}`;
}

function metricsTableRows(
  metricsByAspect: ReadonlyMap<AspectId, AspectMetrics>,
): ReadonlyArray<ReadonlyArray<string>> {
  return [...metricsByAspect.entries()]
    .toSorted(([a], [b]) => a.localeCompare(b))
    .map(([aspect, metrics]) => [
      aspect,
      metrics.truePositives.toString(),
      metrics.falsePositives.toString(),
      metrics.falseNegatives.toString(),
      formatRatio(metrics.precision),
      formatRatio(metrics.recall),
      formatRatio(metrics.f1),
      metrics.severityMismatches.toString(),
      metrics.executionFailures.toString(),
      formatCleanFalsePositives(metrics),
    ]);
}

/** Renders the per-aspect metrics as a GitHub-flavoured Markdown table, e.g. for a CI job summary. */
function renderMarkdownRow(cells: ReadonlyArray<string>): string {
  return `| ${cells.join(' | ')} |`;
}

export function formatMetricsMarkdown(
  metricsByAspect: ReadonlyMap<AspectId, AspectMetrics>,
): string {
  const renderRow = renderMarkdownRow;
  const alignment = metricsTableHeader.map((_title, column) => (column === 0 ? ':---' : '---:'));
  return [
    renderRow(metricsTableHeader),
    renderRow(alignment),
    ...metricsTableRows(metricsByAspect).map((row) =>
      renderRow([`\`${row[0] ?? ''}\``, ...row.slice(1)]),
    ),
  ].join('\n');
}

/** Renders the per-aspect metrics as a fixed-width text table, sorted by aspect id. */
export function formatMetricsTable(metricsByAspect: ReadonlyMap<AspectId, AspectMetrics>): string {
  const header = metricsTableHeader;
  const rows = metricsTableRows(metricsByAspect);

  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]?.length ?? 0)),
  );
  const renderRow = (cells: ReadonlyArray<string>): string =>
    cells
      .map((cell, column) =>
        column === 0 ? cell.padEnd(widths[column] ?? 0) : cell.padStart(widths[column] ?? 0),
      )
      .join('  ');

  const separator = widths.map((width) => '-'.repeat(width)).join('  ');
  return [renderRow(header), separator, ...rows.map((row) => renderRow(row))].join('\n');
}
