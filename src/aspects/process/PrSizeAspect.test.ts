import { describe, it, expect } from 'vitest';

import { PrSizeAspect } from './PrSizeAspect';
import { type AuditConfig, type AuditContext } from '../../types';

describe('PrSizeAspect', () => {
  const aspect = new PrSizeAspect();

  const mockPrContext = (
    changedFiles: ReadonlyArray<string>,
    diffMap: Record<string, string>,
    config: AuditConfig = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files: [],
      config,
      isPullRequestMode: true,
      getChangedFiles: async () => changedFiles,
      getDiff: async (file?: string) => (file === undefined ? '' : (diffMap[file] ?? '')),
      readFile: async () => '',
      fileExists: async () => false,
    }) as unknown as AuditContext;

  const buildDiff = (added: number, deleted: number): string => {
    const lines: Array<string> = ['+++ b/file', '--- a/file'];
    for (let index = 0; index < added; index += 1) {
      lines.push(`+added line ${index.toString()}`);
    }
    for (let index = 0; index < deleted; index += 1) {
      lines.push(`-deleted line ${index.toString()}`);
    }
    return lines.join('\n');
  };

  it('should skip in non-PR mode', async () => {
    const context = {
      projectRoot: '/test',
      files: [],
      config: {},
      isPullRequestMode: false,
      getChangedFiles: async () => [],
      getDiff: async () => '',
      readFile: async () => '',
      fileExists: async () => false,
    } as unknown as AuditContext;

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('only applicable in PR mode');
  });

  it('should return a perfect score when no files changed', async () => {
    const context = mockPrContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('No changed files');
  });

  it('should give a high score to a small PR', async () => {
    const context = mockPrContext(['src/small.ts'], {
      'src/small.ts': buildDiff(20, 0),
    });
    const result = await aspect.run(context);
    expect(result.score).toBeGreaterThan(90);
    expect(result.issues).toHaveLength(0);
  });

  it('should give a low score to a large PR', async () => {
    const context = mockPrContext(['src/large.ts'], {
      'src/large.ts': buildDiff(6000, 0),
    });
    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(40);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('should weight test files lighter than source files', async () => {
    const sourceContext = mockPrContext(['src/feature.ts'], {
      'src/feature.ts': buildDiff(500, 0),
    });
    const testContext = mockPrContext(['src/feature.test.ts'], {
      'src/feature.test.ts': buildDiff(500, 0),
    });

    const sourceResult = await aspect.run(sourceContext);
    const testResult = await aspect.run(testContext);

    expect(testResult.score).toBeGreaterThan(sourceResult.score);
  });

  it('should weight storybook files lighter than source files', async () => {
    const sourceContext = mockPrContext(['src/Button.tsx'], {
      'src/Button.tsx': buildDiff(400, 0),
    });
    const storyContext = mockPrContext(['src/Button.stories.tsx'], {
      'src/Button.stories.tsx': buildDiff(400, 0),
    });

    const sourceResult = await aspect.run(sourceContext);
    const storyResult = await aspect.run(storyContext);

    expect(storyResult.score).toBeGreaterThan(sourceResult.score);
  });

  it('should weight deletions lighter than additions', async () => {
    const additionContext = mockPrContext(['src/added.ts'], {
      'src/added.ts': buildDiff(400, 0),
    });
    const deletionContext = mockPrContext(['src/removed.ts'], {
      'src/removed.ts': buildDiff(0, 400),
    });

    const additionResult = await aspect.run(additionContext);
    const deletionResult = await aspect.run(deletionContext);

    expect(deletionResult.score).toBeGreaterThan(additionResult.score);
  });

  it('should penalize file spread across many files', async () => {
    const manyFiles = Array.from(
      { length: 30 },
      (_unused, index) => `src/file${index.toString()}.ts`,
    );
    const diffMap: Record<string, string> = {};
    for (const file of manyFiles) {
      diffMap[file] = buildDiff(2, 0);
    }
    const spreadContext = mockPrContext(manyFiles, diffMap);

    const concentratedContext = mockPrContext(['src/single.ts'], {
      'src/single.ts': buildDiff(60, 0),
    });

    const spreadResult = await aspect.run(spreadContext);
    const concentratedResult = await aspect.run(concentratedContext);

    expect(spreadResult.score).toBeLessThan(concentratedResult.score);
  });

  it('should apply config overrides for file type weights', async () => {
    const diff = buildDiff(400, 0);
    const defaultContext = mockPrContext(['src/feature.ts'], { 'src/feature.ts': diff });
    const overrideContext = mockPrContext(
      ['src/feature.ts'],
      { 'src/feature.ts': diff },
      { prSize: { fileTypeWeights: { source: 0.1 } } },
    );

    const defaultResult = await aspect.run(defaultContext);
    const overrideResult = await aspect.run(overrideContext);

    expect(overrideResult.score).toBeGreaterThan(defaultResult.score);
  });

  it('should apply config override for scale', async () => {
    const diff = buildDiff(400, 0);
    const defaultContext = mockPrContext(['src/feature.ts'], { 'src/feature.ts': diff });
    const steeperContext = mockPrContext(
      ['src/feature.ts'],
      { 'src/feature.ts': diff },
      { prSize: { scale: 100 } },
    );

    const defaultResult = await aspect.run(defaultContext);
    const steeperResult = await aspect.run(steeperContext);

    expect(steeperResult.score).toBeLessThan(defaultResult.score);
  });
});
