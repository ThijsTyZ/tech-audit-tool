import chalk from 'chalk';

import { type AspectTiming } from '../types';

const millisecondsPerSecond = 1000;
const bytesPerMegabyte = 1024 * 1024;

function formatDuration(durationMs: number): string {
  if (durationMs < millisecondsPerSecond) return `${String(durationMs)}ms`;
  return `${(durationMs / millisecondsPerSecond).toFixed(1)}s`;
}

function formatHeapDelta(bytes: number): string {
  return `+${(bytes / bytesPerMegabyte).toFixed(1)} MB`;
}

/**
 * Plain-text table of the per-aspect timings, slowest first. Cached aspects did not run, so
 * they are listed last without numbers.
 */
export function formatTimingsTable(timings: ReadonlyArray<AspectTiming>): string {
  const sortedTimings = timings.toSorted((first, second) => {
    if (first.isCached !== second.isCached) return first.isCached ? 1 : -1;
    return second.durationMs - first.durationMs;
  });
  const header = ['Aspect', 'Duration', 'AI time', 'Peak heap'] as const;
  const rows = sortedTimings.map((timing) =>
    timing.isCached
      ? [timing.aspectName, 'cached', '-', '-']
      : [
          timing.aspectName,
          formatDuration(timing.durationMs),
          formatDuration(timing.aiDurationMs),
          formatHeapDelta(timing.peakHeapDeltaBytes),
        ],
  );
  const totalDurationMs = timings.reduce((sum, timing) => sum + timing.durationMs, 0);
  const totalAiDurationMs = timings.reduce((sum, timing) => sum + timing.aiDurationMs, 0);
  const totalRow = [
    'Total (sum of aspects)',
    formatDuration(totalDurationMs),
    formatDuration(totalAiDurationMs),
    '',
  ];

  const allRows = [[...header], ...rows, totalRow];
  const columnWidths = header.map((_, columnIndex) =>
    Math.max(...allRows.map((row) => (row[columnIndex] ?? '').length)),
  );
  const formatRow = (row: ReadonlyArray<string>): string =>
    row
      .map((cell, columnIndex) => {
        const width = columnWidths[columnIndex] ?? 0;
        return columnIndex === 0 ? cell.padEnd(width) : cell.padStart(width);
      })
      .join('  ')
      .trimEnd();
  const separator = columnWidths.map((width) => '-'.repeat(width)).join('  ');

  return [
    formatRow(header),
    separator,
    ...rows.map((row) => formatRow(row)),
    separator,
    formatRow(totalRow),
  ].join('\n');
}

/** Prints the `--profile-timings` table, with a caveat when aspects ran concurrently. */
export function printTimingsTable(
  timings: ReadonlyArray<AspectTiming>,
  isConcurrent: boolean,
): void {
  if (timings.length === 0) return;
  console.log(chalk.bold('\nAspect timings (slowest first):'));
  console.log(formatTimingsTable(timings));
  if (isConcurrent) {
    console.log(
      chalk.dim(
        'Aspects ran concurrently: durations include waiting for shared CPU and the peak heap ' +
          'is process-wide. Pass --concurrency 1 (or set "concurrency": 1 in .techauditrc.json) ' +
          'for per-aspect numbers.',
      ),
    );
  }
}
