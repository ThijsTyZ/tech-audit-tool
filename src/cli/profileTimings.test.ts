import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from 'vitest';

import { formatTimingsTable, printTimingsTable } from './profileTimings';
import { type AspectId, type AspectTiming } from '../types';

function makeTiming(name: string, overrides: Partial<AspectTiming> = {}): AspectTiming {
  return {
    aspectId: name as AspectId,
    aspectName: name,
    durationMs: 0,
    aiDurationMs: 0,
    peakHeapDeltaBytes: 0,
    isCached: false,
    ...overrides,
  };
}

const timings: ReadonlyArray<AspectTiming> = [
  makeTiming('Fast', { durationMs: 120, peakHeapDeltaBytes: 1024 * 1024 }),
  makeTiming('Cached', { isCached: true }),
  makeTiming('Slow', {
    durationMs: 12_400,
    aiDurationMs: 9000,
    peakHeapDeltaBytes: 85 * 1024 * 1024,
  }),
];

describe('formatTimingsTable', () => {
  it('lists the slowest aspect first and cached aspects last', () => {
    const lines = formatTimingsTable(timings).split('\n');

    expect(lines[0]).toMatch(/^Aspect\s+Duration\s+AI time\s+Peak heap$/);
    expect(lines[2]).toMatch(/^Slow\s+12\.4s\s+9\.0s\s+\+85\.0 MB$/);
    expect(lines[3]).toMatch(/^Fast\s+120ms\s+0ms\s+\+1\.0 MB$/);
    expect(lines[4]).toMatch(/^Cached\s+cached\s+-\s+-$/);
  });

  it('ends with the summed durations', () => {
    const lines = formatTimingsTable(timings).split('\n');

    expect(lines.at(-1)).toMatch(/^Total \(sum of aspects\)\s+12\.5s\s+9\.0s$/);
  });

  it('aligns every row to the same width', () => {
    const lines = formatTimingsTable(timings).split('\n');
    const separatorWidth = lines[1]?.length ?? 0;

    expect(lines[2]).toHaveLength(separatorWidth);
  });
});

describe('printTimingsTable', () => {
  let log: MockInstance<typeof console.log>;

  beforeEach(() => {
    log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('adds a concurrency caveat when aspects ran concurrently', () => {
    printTimingsTable(timings, true);

    expect(log.mock.calls.flat().join('\n')).toContain('"concurrency": 1');
  });

  it('leaves the caveat out for a sequential run', () => {
    printTimingsTable(timings, false);

    expect(log.mock.calls.flat().join('\n')).not.toContain('"concurrency": 1');
  });

  it('prints nothing without timings', () => {
    printTimingsTable([], true);

    expect(log).not.toHaveBeenCalled();
  });
});
