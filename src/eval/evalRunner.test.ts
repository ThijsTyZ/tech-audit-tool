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

  it('skips fixtures without a selected aspect', async () => {
    const results = await runEvalCorpus([fixture(), fixture({ name: 'other' })], {
      aspectFilter: new Set(['secrets']),
    });

    expect(results).toEqual([]);
  });
});
