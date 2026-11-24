import { describe, it, expect } from 'vitest';

import { MagicValuesAspect } from './MagicValuesAspect';
import { type AuditContext } from '../../types';

describe('MagicValuesAspect', () => {
  const aspect = new MagicValuesAspect();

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

  it('should return score 100 for clean files', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'const MAX_RETRIES = 5;\nif (retries === MAX_RETRIES) { return; }',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should detect magic numbers in comparisons', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'if (count === 42) { doSomething(); }',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic number 42'))).toBe(true);
  });

  it('should not flag allowed numbers', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'if (count === 0) { return; }\nif (index === 1) { continue; }',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic number'))).toBe(false);
  });

  it('should not flag const declarations', async () => {
    const context = mockContext(['src/config.ts'], {
      'src/config.ts': [
        'const TIMEOUT = 5000;',
        'class Limits {',
        '  static readonly MAX_SIZE = 1048576;',
        '}',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic number'))).toBe(false);
  });

  it('should detect repeated magic strings', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': [
        "if (status === 'pending') { handlePending(); }",
        "if (status === 'pending') { showPending(); }",
        "if (order.status === 'pending') { notify(); }",
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic string'))).toBe(true);
  });

  it('should not flag common framework strings', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': [
        "app.get('/api', handler);",
        "app.post('/api', handler);",
        "app.delete('/api', handler);",
      ].join('\n'),
    });
    const result = await aspect.run(context);
    // 'GET', 'POST', 'DELETE' are in commonStrings, but these are method calls not string literals
    expect(result.issues.some((issue) => issue.message.includes('Magic string "GET"'))).toBe(false);
  });

  it('should not flag array literal elements or index access', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'const values = [10000, 20000, 30000];\nconst third = values[2];',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic number'))).toBe(false);
  });

  it('should not flag enum member values', async () => {
    const context = mockContext(['src/status.ts'], {
      'src/status.ts': 'enum Status {\n  Active = 42,\n  Inactive = 99,\n}',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic number'))).toBe(false);
  });

  it('should not flag numbers nested in a returned JSX element, object or call', async () => {
    const context = mockContext(['src/card.tsx'], {
      'src/card.tsx': [
        'export function Card(): JSX.Element {',
        '  return <img src="/a.webp" width={320} height={240} />;',
        '}',
        'export function size(): { readonly width: number } {',
        '  return { width: 320 };',
        '}',
        'export function scaled(value: number): number {',
        '  return Math.round(value * 37);',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should flag a number that is the returned value or computes it', async () => {
    const context = mockContext(['src/rate.ts'], {
      'src/rate.ts': [
        'export function rate(isMember: boolean): number {',
        '  return isMember ? 0.85 : 0.95;',
        '}',
        'export function fee(amount: number): number {',
        '  return amount * 0.029;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues.map((issue) => issue.message)).toEqual([
      'Magic number 0.85 in condition or return',
      'Magic number 0.95 in condition or return',
      'Magic number 0.029 in condition or return',
    ]);
  });

  it('should not flag function-call arguments', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'setTimeout(callback, 12345);',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic number'))).toBe(false);
  });

  it('should not flag string import specifiers', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': [
        "import { longModuleName } from 'longModuleName';",
        "import { longModuleName2 } from 'longModuleName';",
        "import { longModuleName3 } from 'longModuleName';",
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic string'))).toBe(false);
  });

  it('should skip files that fail to parse', async () => {
    const context = mockContext(['src/broken.ts'], {
      'src/broken.ts': 'const x = {{{ this is not valid syntax @@@',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  describe('pull request mode', () => {
    const mockPrContext = (
      files: Array<string>,
      fileContentMap: Record<string, string>,
      diff: string,
    ): AuditContext =>
      ({
        projectRoot: '/test',
        files: [],
        isPullRequestMode: true,
        readFile: async (path: string) => fileContentMap[path] ?? '',
        fileExists: async () => false,
        getChangedFiles: async () => files,
        getDiff: async () => diff,
      }) as unknown as AuditContext;

    it('only reports magic numbers on changed lines', async () => {
      const content = 'if (count === 42) { doSomething(); }\nif (other === 99) { doOther(); }';
      const diff = [
        'diff --git a/src/app.ts b/src/app.ts',
        '--- a/src/app.ts',
        '+++ b/src/app.ts',
        '@@ -1,1 +1,1 @@',
        '+if (count === 42) { doSomething(); }',
      ].join('\n');

      const context = mockPrContext(['src/app.ts'], { 'src/app.ts': content }, diff);
      const result = await aspect.run(context);

      expect(result.issues.some((issue) => issue.message.includes('Magic number 42'))).toBe(true);
      expect(result.issues.some((issue) => issue.message.includes('Magic number 99'))).toBe(false);
    });

    it('reports nothing for a file with no recognizable changed ranges', async () => {
      const content = 'if (count === 42) { doSomething(); }';
      const context = mockPrContext(['src/app.ts'], { 'src/app.ts': content }, '');
      const result = await aspect.run(context);

      expect(result.issues).toHaveLength(0);
    });

    it('matches diff paths (relative to the monorepo root) with project-relative issue paths', async () => {
      // Diff paths are relative to the git/monorepo root, while the audited
      // sub-project's files are relative to its own project root — these
      // must be reconciled via absolute-path comparison.
      const content = 'if (count === 42) { doSomething(); }';
      const diff = [
        'diff --git a/packages/api/src/app.ts b/packages/api/src/app.ts',
        '--- a/packages/api/src/app.ts',
        '+++ b/packages/api/src/app.ts',
        '@@ -1,1 +1,1 @@',
        '+if (count === 42) { doSomething(); }',
      ].join('\n');

      const context = {
        projectRoot: '/test/packages/api',
        monorepoRoot: '/test',
        files: [],
        isPullRequestMode: true,
        readFile: async (path: string) => ({ 'src/app.ts': content })[path] ?? '',
        fileExists: async () => false,
        getChangedFiles: async () => ['src/app.ts'],
        getDiff: async () => diff,
      } as unknown as AuditContext;

      const result = await aspect.run(context);

      expect(result.issues.some((issue) => issue.message.includes('Magic number 42'))).toBe(true);
    });
  });
});
