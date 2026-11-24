import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type EvalFixture } from './evalCorpus';
import { runEvalCorpus, runFixture } from './evalRunner';
import { type AspectId } from '../types';

const todoComments = 'todo-comments' as AspectId;
const hardcodedUrls = 'hardcoded-urls' as AspectId;

describe('evalRunner', () => {
  let projectDirectory: string;

  beforeEach(async () => {
    projectDirectory = await mkdtemp(path.join(os.tmpdir(), 'eval-runner-test-'));
    await mkdir(path.join(projectDirectory, 'src'));
    await writeFile(
      path.join(projectDirectory, 'src', 'orders.ts'),
      [
        'export function total(prices: ReadonlyArray<number>): number {',
        '  // TODO: apply discounts',
        '  return prices.reduce((sum, price) => sum + price, 0);',
        '}',
        '// FIXME: remove once the tax service exists',
        '',
      ].join('\n'),
    );
  });

  afterEach(async () => {
    await rm(projectDirectory, { recursive: true, force: true });
  });

  function fixture(overrides: Partial<EvalFixture> = {}): EvalFixture {
    return {
      name: 'orders',
      description: 'TODO markers',
      projectDirectory,
      aspects: [todoComments, hardcodedUrls],
      issues: [{ aspect: todoComments, file: 'src/orders.ts', line: 2 }],
      ...overrides,
    };
  }

  it('runs the aspects on a copy of the project and matches relative paths', async () => {
    const result = await runFixture(fixture());

    expect(result.fixture).toBe('orders');
    expect(result.countsByAspect.get(todoComments)).toMatchObject({
      truePositives: 1,
      falsePositives: 1,
      falseNegatives: 0,
      executionFailures: 0,
    });
    expect(result.countsByAspect.get(hardcodedUrls)).toMatchObject({
      truePositives: 0,
      falsePositives: 0,
    });
    expect(result.falsePositives).toEqual([
      expect.objectContaining({ aspect: todoComments, file: 'src/orders.ts', line: 5 }),
    ]);
  });

  it('only evaluates aspects in the filter, dropping their annotations too', async () => {
    const result = await runFixture(fixture(), { aspectFilter: new Set(['hardcoded-urls']) });

    expect([...result.countsByAspect.keys()]).toEqual([hardcodedUrls]);
    expect(result.falseNegatives).toEqual([]);
  });

  it('rejects unknown and Docker-only aspects', async () => {
    await expect(runFixture(fixture({ aspects: ['no-such-aspect' as AspectId] }))).rejects.toThrow(
      /unknown aspect "no-such-aspect"/,
    );
    await expect(runFixture(fixture({ aspects: ['sonarjs' as AspectId] }))).rejects.toThrow(
      /requires Docker/,
    );
  });

  it('counts every finding on a fixture without annotations as a clean false positive', async () => {
    const result = await runFixture(fixture({ issues: [] }));

    expect(result.countsByAspect.get(todoComments)).toMatchObject({
      falsePositives: 2,
      cleanRuns: 1,
      cleanFalsePositives: 2,
    });
  });

  it('runs a PR-mode scenario on a base and a PR commit and classifies findings by the diff', async () => {
    const baseDirectory = await mkdtemp(path.join(os.tmpdir(), 'eval-runner-base-'));
    try {
      await mkdir(path.join(baseDirectory, 'src'));
      await writeFile(
        path.join(baseDirectory, 'src', 'orders.ts'),
        [
          'export function total(prices: ReadonlyArray<number>): number {',
          '  // TODO: apply discounts',
          '  return prices.reduce((sum, price) => sum + price, 0);',
          '}',
          '',
        ].join('\n'),
      );

      const result = await runFixture(
        fixture({
          baseDirectory,
          aspects: [todoComments],
          issues: [
            { aspect: todoComments, file: 'src/orders.ts', line: 2, diff: 'pre-existing' },
            { aspect: todoComments, file: 'src/orders.ts', line: 5, diff: 'in-diff' },
          ],
        }),
      );

      expect([...result.countsByAspect.keys()]).toEqual(['todo-comments@pr']);
      expect(result.countsByAspect.get('todo-comments@pr' as AspectId)).toMatchObject({
        truePositives: 2,
        falsePositives: 0,
        falseNegatives: 0,
      });
    } finally {
      await rm(baseDirectory, { recursive: true, force: true });
    }
  });

  it('skips fixtures without a selected aspect', async () => {
    const results = await runEvalCorpus([fixture(), fixture({ name: 'other' })], {
      aspectFilter: new Set(['secrets']),
    });

    expect(results).toEqual([]);
  });
});
