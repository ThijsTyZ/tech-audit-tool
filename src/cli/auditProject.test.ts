import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { getAvailableAspects } from '../config/aspects';
import { defaultBaselineFileName } from '../core/Baseline';
import { type AspectId, type AuditResult, type FailedAspect } from '../types';
import {
  applyAiBatchOption,
  applyAiBudgetOption,
  batchAiAspectTimeoutMs,
  applyConcurrencyOption,
  applyMaxMemoryOption,
  forkToolingSkipReason,
  skipForkProjectTooling,
  updateBaseline,
} from './auditProject';

const failedAspect: FailedAspect = {
  aspectId: 'secrets' as AspectId,
  aspectName: 'Secrets',
  reason: 'Timed out after 60s',
  isTimeout: true,
};

function makeResult(overrides: Partial<AuditResult> = {}): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2026-01-01T00:00:00.000Z',
    overallScore: 90,
    aspects: [
      {
        aspectId: 'todo-comments' as AspectId,
        aspectName: 'TODO Comments',
        score: 90,
        summary: '1 marker',
        details: '',
        issues: [{ severity: 'low', message: 'TODO found', filePath: 'index.ts', line: 1 }],
      },
    ],
    ...overrides,
  };
}

describe('updateBaseline', () => {
  let directory: string;
  let baselineFile: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'update-baseline-test-'));
    baselineFile = path.join(directory, defaultBaselineFileName);
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await rm(directory, { recursive: true, force: true });
  });

  const project = (): { name: string; path: string; isRoot: boolean } => ({
    name: 'test-project',
    path: directory,
    isRoot: true,
  });

  it('writes the baseline for a run without failures', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    expect(await updateBaseline(project(), 1, makeResult(), undefined)).toBe(true);

    const written = JSON.parse(await readFile(baselineFile, 'utf8')) as {
      readonly fingerprints: ReadonlyArray<string>;
    };
    expect(written.fingerprints).toHaveLength(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('leaves the existing baseline untouched when no aspect produced a result', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const existing = '{"version":1,"generatedAt":"2026-01-01","fingerprints":["kept"]}\n';
    await writeFile(baselineFile, existing, 'utf8');

    const isWritten = await updateBaseline(
      project(),
      1,
      makeResult({ aspects: [], overallScore: 0, failedAspects: [failedAspect] }),
      undefined,
    );

    expect(isWritten).toBe(false);
    expect(await readFile(baselineFile, 'utf8')).toBe(existing);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Baseline not updated'));
  });

  it('leaves the existing baseline untouched when every aspect was skipped', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const existing = '{"version":1,"generatedAt":"2026-01-01","fingerprints":["kept"]}\n';
    await writeFile(baselineFile, existing, 'utf8');

    const isWritten = await updateBaseline(
      project(),
      1,
      makeResult({
        aspects: [],
        overallScore: 0,
        skippedAspects: [
          {
            aspectId: 'typescript' as AspectId,
            aspectName: 'TypeScript Configuration',
            reason: 'TypeScript is not installed in the project',
          },
        ],
      }),
      undefined,
    );

    expect(isWritten).toBe(false);
    expect(await readFile(baselineFile, 'utf8')).toBe(existing);
  });

  it('writes the baseline but warns when some aspects failed', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const isWritten = await updateBaseline(
      project(),
      1,
      makeResult({ failedAspects: [failedAspect] }),
      undefined,
    );

    expect(isWritten).toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('Secrets'));
  });

  it('warns when several projects share one absolute baseline path', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await updateBaseline(project(), 2, makeResult(), path.join(directory, 'shared.json'));

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('absolute baseline path'));
  });
});

describe('applyConcurrencyOption', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the config when --concurrency is not given', () => {
    const config = { concurrency: 3 };

    expect(applyConcurrencyOption(config, {})).toBe(config);
  });

  it('overrides the config concurrency with --concurrency', () => {
    expect(applyConcurrencyOption({ concurrency: 3, ignore: [] }, { concurrency: '8' })).toEqual({
      concurrency: 8,
      ignore: [],
    });
  });

  it.each(['0', '-2', '2.5', 'many'])('warns about and ignores --concurrency %s', (value) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = { concurrency: 3 };

    expect(applyConcurrencyOption(config, { concurrency: value })).toBe(config);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"${value}"`));
  });
});

describe('applyMaxMemoryOption', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the config when --max-memory is not given', () => {
    const config = { largeRepository: { maxMemoryMb: 512 } };

    expect(applyMaxMemoryOption(config, {})).toBe(config);
  });

  it('overrides largeRepository.maxMemoryMb and keeps the other limits', () => {
    expect(
      applyMaxMemoryOption(
        { largeRepository: { sampleSize: 100, maxMemoryMb: 512 } },
        { maxMemory: '2048' },
      ),
    ).toEqual({ largeRepository: { sampleSize: 100, maxMemoryMb: 2048 } });
  });

  it.each(['0', '-1', '1.5', 'lots'])('warns about and ignores --max-memory %s', (value) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = {};

    expect(applyMaxMemoryOption(config, { maxMemory: value })).toBe(config);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"${value}"`));
  });
});

describe('applyAiBatchOption', () => {
  it('raises the AI aspect timeout in batch mode', () => {
    expect(applyAiBatchOption({ concurrency: 2 }, { aiBatch: true })).toEqual({
      concurrency: 2,
      aiAspectTimeoutMs: batchAiAspectTimeoutMs,
    });
  });

  it('keeps a configured AI aspect timeout and the config without batch mode', () => {
    const configured = { aiAspectTimeoutMs: 600_000 };
    const plain = {};

    expect(applyAiBatchOption(configured, { aiBatch: true })).toBe(configured);
    expect(applyAiBatchOption(plain, {})).toBe(plain);
  });
});

describe('applyAiBudgetOption', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('keeps the config when --ai-budget is not given', () => {
    const config = { aiCost: { budgetUsd: 3 } };

    expect(applyAiBudgetOption(config, {})).toBe(config);
  });

  it('overrides the config budget and keeps the configured prices', () => {
    const pricing = { 'gpt-4o': { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 } };

    expect(applyAiBudgetOption({ aiCost: { budgetUsd: 3, pricing } }, { aiBudget: '0.5' })).toEqual(
      { aiCost: { budgetUsd: 0.5, pricing } },
    );
  });

  it.each(['0', '-1', 'cheap', ''])('warns about and ignores --ai-budget "%s"', (value) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = {};

    expect(applyAiBudgetOption(config, { aiBudget: value })).toBe(config);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('--ai-budget'));
  });
});

describe('skipForkProjectTooling', () => {
  const availableAspects = getAvailableAspects({});
  const selection = {
    runnableAspectIds: ['eslint', 'typescript', 'npm-audit', 'strict-eslint', 'todo-comments'].map(
      (id) => id as AspectId,
    ),
    skippedAspects: [],
  };

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("skips aspects that run the fork's own code on the host, with the reason", () => {
    const result = skipForkProjectTooling(selection, availableAspects, { isForkPullRequest: true });

    expect(result.runnableAspectIds).toEqual(['strict-eslint', 'todo-comments']);
    expect(result.skippedAspects.map((aspect) => aspect.aspectId)).toEqual([
      'eslint',
      'typescript',
      'npm-audit',
    ]);
    expect(result.skippedAspects[0]?.reason).toBe(forkToolingSkipReason);
  });

  it('runs everything for a PR from the same repository or with --allow-fork-tooling', () => {
    expect(skipForkProjectTooling(selection, availableAspects, {})).toBe(selection);
    expect(
      skipForkProjectTooling(selection, availableAspects, {
        isForkPullRequest: true,
        allowForkTooling: true,
      }),
    ).toBe(selection);
  });
});
