import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { generateLargeRepository } from './largeRepositoryFixture';
import { runAudit } from '../api/runAudit';
import { defaultSampleSize, defaultSamplingFileThreshold } from '../core/LargeRepository';

/**
 * Large-repository performance test: audits a synthetic 50k-file project and checks that the
 * run stays below a documented memory bound. Not part of `npm run test`; run it with
 * `npm run perf:large-repo` (override the size with LARGE_REPO_FILES).
 */
const fileCount = Number(process.env['LARGE_REPO_FILES'] ?? '50000');

/** Peak resident set size the audit may reach, documented in the README. */
const memoryBoundMb = 2048;

/** The defaults at 50k files; a smaller LARGE_REPO_FILES run scales them down to still sample. */
const largeRepository = {
  fileThreshold: Math.min(defaultSamplingFileThreshold, Math.floor(fileCount / 2)),
  sampleSize: Math.min(defaultSampleSize, Math.floor(fileCount / 10)),
  maxMemoryMb: memoryBoundMb,
};

const bytesPerMegabyte = 1024 * 1024;

/** Static aspects: some sampled on a large repository, some always over every file. */
const aspectIds = [
  'todo-comments',
  'magic-values',
  'typescript-casting',
  'variable-declaration',
  'commented-code',
  'secrets',
];

describe('large repository', () => {
  let root: string;

  beforeAll(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'techaudit-large-repo-'));
    await generateLargeRepository(root, { fileCount });
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it(`audits ${fileCount.toString()} files within ${memoryBoundMb.toString()} MB`, async () => {
    let peakBytes = process.memoryUsage().rss;
    const sampler = setInterval(() => {
      peakBytes = Math.max(peakBytes, process.memoryUsage().rss);
    }, 50);
    const startTime = performance.now();

    const result = await runAudit({
      projectPath: root,
      aspectIds,
      config: { largeRepository },
    });

    clearInterval(sampler);
    const peakMb = Math.round(peakBytes / bytesPerMegabyte);
    const seconds = Math.round((performance.now() - startTime) / 1000);
    // Straight to stderr: the result is the point of the run, and vitest may hold back console output.
    process.stderr.write(
      `Audited ${(result.filesScanned?.length ?? 0).toString()} files in ${seconds.toString()} s; peak RSS ${peakMb.toString()} MB.\n`,
    );

    expect(result.skippedAspects ?? []).toEqual([]);
    expect(new Set(result.aspects.map((aspect) => aspect.aspectId))).toEqual(new Set(aspectIds));
    const sampled = result.aspects.filter((aspect) => aspect.sampling !== undefined);
    expect(new Set(sampled.map((aspect) => aspect.aspectId))).toEqual(
      new Set(aspectIds.filter((aspectId) => aspectId !== 'secrets')),
    );
    expect(peakMb).toBeLessThan(memoryBoundMb);
  });
});
