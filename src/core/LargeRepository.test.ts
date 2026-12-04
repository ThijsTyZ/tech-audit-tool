import { describe, expect, it } from 'vitest';

import {
  formatSamplingNote,
  isSampledSourceFile,
  memoryLimitReason,
  planSampling,
  selectSample,
} from './LargeRepository';

const sourceFiles = (count: number): Array<string> =>
  Array.from({ length: count }, (_, position) => `src/module${position.toString()}.ts`);

describe('selectSample', () => {
  it('returns every file when there are no more than the sample size', () => {
    const files = sourceFiles(3);
    expect(selectSample(files, 5)).toBe(files);
  });

  it('picks the same files on every run, in the original order', () => {
    const files = sourceFiles(100);

    const sample = selectSample(files, 10);

    expect(sample).toHaveLength(10);
    expect(selectSample(files, 10)).toEqual(sample);
    expect(sample).toEqual(files.filter((file) => sample.includes(file)));
  });

  it('changes by at most the added file when the project grows', () => {
    const files = sourceFiles(100);
    const before = selectSample(files, 10);

    const after = selectSample([...files, 'src/new.ts'], 10);

    const dropped = before.filter((file) => !after.includes(file));
    expect(dropped.length).toBeLessThanOrEqual(1);
  });
});

describe('planSampling', () => {
  it('samples only source files and keeps every other file', () => {
    const files = ['package.json', 'README.md', ...sourceFiles(30)];

    const plan = planSampling(files, { fileThreshold: 20, sampleSize: 10 });

    expect(plan?.sampling).toEqual({ analysedFileCount: 10, totalFileCount: 30 });
    expect(plan?.files).toHaveLength(12);
    expect(plan?.files).toEqual(expect.arrayContaining(['package.json', 'README.md']));
  });

  it('does not sample at or below the threshold, or when the sample would cover everything', () => {
    expect(planSampling(sourceFiles(20), { fileThreshold: 20, sampleSize: 10 })).toBeUndefined();
    expect(planSampling(sourceFiles(30), { fileThreshold: 20, sampleSize: 40 })).toBeUndefined();
    expect(planSampling(sourceFiles(30), undefined)).toBeUndefined();
  });
});

describe('isSampledSourceFile', () => {
  it('matches script and component files only', () => {
    expect(isSampledSourceFile('src/a.tsx')).toBe(true);
    expect(isSampledSourceFile('src/a.vue')).toBe(true);
    expect(isSampledSourceFile('package.json')).toBe(false);
    expect(isSampledSourceFile('src/styles.css')).toBe(false);
  });
});

describe('formatSamplingNote', () => {
  it('says how much was analysed', () => {
    expect(formatSamplingNote({ analysedFileCount: 5000, totalFileCount: 50_000 })).toBe(
      'Sampled: analysed 5,000 of 50,000 source files (10%); findings and score cover only the sample.',
    );
  });
});

describe('memoryLimitReason', () => {
  const megabytes = (count: number): number => count * 1024 * 1024;

  it('allows everything without a limit or below it', () => {
    expect(memoryLimitReason(undefined, megabytes(10_000))).toBeUndefined();
    expect(memoryLimitReason(512, megabytes(512))).toBeUndefined();
  });

  it('explains the skip above the limit', () => {
    expect(memoryLimitReason(512, megabytes(600))).toBe(
      'memory limit reached before this aspect started (600 MB used, limit 512 MB)',
    );
  });
});
