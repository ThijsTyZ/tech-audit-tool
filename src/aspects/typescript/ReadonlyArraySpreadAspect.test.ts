import { describe, it, expect } from 'vitest';

import { ReadonlyArraySpreadAspect } from './ReadonlyArraySpreadAspect';
import { type AuditContext } from '../../types';

describe('ReadonlyArraySpreadAspect', () => {
  const aspect = new ReadonlyArraySpreadAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('should detect spread-then-sort pattern', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': 'const sorted = [...items].sort((a, b) => a - b);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Spread-then-mutate');
    expect(result.issues[0]?.message).toContain('sort');
  });

  it('should detect spread-then-reverse pattern', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': 'const reversed = [...items].reverse();',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('reverse');
  });

  it('should detect Array.from() on likely arrays', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': 'const mutable = Array.from(readonlyItems);',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Array.from()');
  });

  it('should not flag Array.from() with mapping function', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': 'const doubled = Array.from(items, (x) => x * 2);',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect standalone spread that looks like type conversion', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': 'const mutableFiles = [...files];',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('ReadonlyArray spread');
  });

  it('should not flag spread into completely different name', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': 'const copy = [...originalData];',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should skip comment lines', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': '// const sorted = [...items].sort();',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should ignore non-TypeScript files', async () => {
    const context = mockContext(['src/utils.js'], {
      'src/utils.js': 'const sorted = [...items].sort();',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should return clean result for safe code', async () => {
    const context = mockContext(['src/safe.ts'], {
      'src/safe.ts': 'const items: Array<number> = [1, 2, 3];\nitems.sort();',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });
});
