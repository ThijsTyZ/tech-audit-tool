import { describe, it, expect } from 'vitest';

import { TestQualityAspect } from './TestQualityAspect';
import { type AuditContext } from '../../types';

describe('TestQualityAspect', () => {
  const aspect = new TestQualityAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => filePath in fileContentMap,
      getChangedFiles: async () => files,
      getDiff: async () => '',
    }) as unknown as AuditContext;

  const cleanTestFile = [
    "import { describe, it, expect } from 'vitest';",
    '',
    "import { add } from './add';",
    '',
    "describe('add', () => {",
    "  it('sums two numbers', () => {",
    '    expect(add(1, 2)).toBe(3);',
    '  });',
    '',
    "  it('handles negative numbers', () => {",
    '    expect(add(-1, -2)).toBe(-3);',
    '    expect(add(-1, 1)).toBe(0);',
    '  });',
    '});',
  ].join('\n');

  it('should return score 100 for a clean test file', async () => {
    const context = mockContext(['src/add.test.ts'], { 'src/add.test.ts': cleanTestFile });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
  });

  it('should skip when no test files are in scope', async () => {
    const context = mockContext(['src/add.ts'], { 'src/add.ts': 'export const add = 1;' });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.details).toContain('Skipped');
  });

  it('should detect a test without assertions', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': "it('does something', () => {\n  doSomething();\n});",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('no assertions'))).toBe(true);
    expect(result.score).toBeLessThan(100);
  });

  it('should detect trivial literal assertions', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': "it('works', () => {\n  expect(true).toBe(true);\n});",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Trivial assertion'))).toBe(true);
  });

  it('should detect skipped tests and suites', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': [
        "describe.skip('suite', () => {",
        "  it('a', () => { expect(1).toBe(compute()); });",
        '});',
        "xit('b', () => { expect(2).toBe(compute()); });",
        "it.skip('c', () => { expect(3).toBe(compute()); });",
      ].join('\n'),
    });
    const result = await aspect.run(context);
    const skipped = result.issues.filter((issue) => issue.message.startsWith('Skipped'));
    expect(skipped).toHaveLength(3);
  });

  it('should detect focused tests as high severity', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': "it.only('a', () => { expect(compute()).toBe(1); });",
    });
    const result = await aspect.run(context);
    const focused = result.issues.find((issue) => issue.message.startsWith('Focused'));
    expect(focused?.severity).toBe('high');
  });

  it('should detect flakiness signals', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': [
        "it('waits', async () => {",
        '  await new Promise((resolve) => setTimeout(resolve, 500));',
        '  expect(Date.now()).toBeGreaterThan(0);',
        '  expect(Math.random()).toBeLessThan(1);',
        '  expect(new Date().getFullYear()).toBe(2026);',
        "  await fetch('https://example.com');",
        '});',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    const messages = result.issues.map((issue) => issue.message).join('\n');
    expect(messages).toContain('real setTimeout');
    expect(messages).toContain('Date.now()');
    expect(messages).toContain('Math.random()');
    expect(messages).toContain('new Date()');
    expect(messages).toContain('real network call');
  });

  it('should not flag timers or clock reads when fake timers are used', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': [
        'vi.useFakeTimers();',
        "it('waits', () => {",
        '  setTimeout(callback, 500);',
        '  vi.advanceTimersByTime(500);',
        '  expect(callback).toHaveBeenCalled();',
        '  expect(Date.now()).toBe(0);',
        '});',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should not flag network calls when the HTTP layer is mocked', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': [
        "vi.mock('./api');",
        "it('loads', async () => {",
        "  const response = await fetch('https://example.com');",
        '  expect(response.ok).toBe(true);',
        '});',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should detect a real network call through new XMLHttpRequest()', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': [
        "it('loads', () => {",
        '  const request = new XMLHttpRequest();',
        "  request.open('GET', 'https://example.com');",
        '  expect(request.status).toBe(200);',
        '});',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('real network call via XMLHttpRequest')),
    ).toBe(true);
  });

  it('should detect snapshot-only tests', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': "it('renders', () => {\n  expect(render()).toMatchSnapshot();\n});",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('only via snapshots'))).toBe(true);
  });

  it('should not flag snapshots paired with focused assertions', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': [
        "it('renders', () => {",
        '  const output = render();',
        "  expect(output.title).toBe('Hello');",
        '  expect(output).toMatchSnapshot();',
        '});',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should detect oversized inline snapshots', async () => {
    const snapshotBody = Array.from(
      { length: 40 },
      (_, index) => `  line ${index.toString()}`,
    ).join('\n');
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': [
        "it('renders', () => {",
        "  expect(output.title).toBe('Hello');",
        '  expect(render()).toMatchInlineSnapshot(`',
        snapshotBody,
        '  `);',
        '});',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Oversized inline snapshot'))).toBe(
      true,
    );
  });

  it('should detect oversized snapshot file entries', async () => {
    const snapshotLines = Array.from(
      { length: 100 },
      (_, index) => `line ${index.toString()}`,
    ).join('\n');
    const context = mockContext(['src/__snapshots__/a.test.ts.snap'], {
      'src/__snapshots__/a.test.ts.snap': [
        'exports[`renders big 1`] = `',
        snapshotLines,
        '`;',
        '',
        'exports[`renders small 1`] = `',
        'tiny',
        '`;',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    const oversized = result.issues.filter((issue) => issue.message.includes('Oversized snapshot'));
    expect(oversized).toHaveLength(1);
    expect(oversized[0]?.message).toContain('renders big 1');
  });

  it('should only report snapshot entries touched by the PR', async () => {
    const bigEntry = (name: string): string =>
      [
        `exports[\`${name}\`] = \``,
        Array.from({ length: 100 }, (_, index) => `line ${index.toString()}`).join('\n'),
        '`;',
      ].join('\n');
    const snapshotContent = [bigEntry('untouched 1'), '', bigEntry('touched 1')].join('\n');
    const diff = [
      'diff --git a/src/__snapshots__/a.test.ts.snap b/src/__snapshots__/a.test.ts.snap',
      '--- a/src/__snapshots__/a.test.ts.snap',
      '+++ b/src/__snapshots__/a.test.ts.snap',
      '@@ -103,0 +104,3 @@',
      '+exports[`touched 1`] = `',
      '+line 0',
      '+`;',
    ].join('\n');

    const context = {
      projectRoot: '/test',
      files: ['src/__snapshots__/a.test.ts.snap'],
      isPullRequestMode: true,
      readFile: async () => snapshotContent,
      fileExists: async () => true,
      getChangedFiles: async () => ['src/__snapshots__/a.test.ts.snap'],
      getDiff: async () => diff,
    } as unknown as AuditContext;

    const result = await aspect.run(context);
    const oversized = result.issues.filter((issue) => issue.message.includes('Oversized snapshot'));
    expect(oversized).toHaveLength(1);
    expect(oversized[0]?.message).toContain('touched 1');
  });

  it('should count only assertions on changed lines in PR mode', async () => {
    const fileContent = [
      "it('pre-existing', () => {",
      '  expect(compute()).toBe(1);',
      '  expect(compute()).toBe(2);',
      '});',
      "it('added', () => {",
      '  expect(compute()).toBe(3);',
      '});',
    ].join('\n');
    const diff = [
      'diff --git a/src/a.test.ts b/src/a.test.ts',
      '--- a/src/a.test.ts',
      '+++ b/src/a.test.ts',
      '@@ -4,0 +5,3 @@',
      "+it('added', () => {",
      '+  expect(compute()).toBe(3);',
      '+});',
    ].join('\n');

    const context = {
      projectRoot: '/test',
      files: ['src/a.test.ts'],
      isPullRequestMode: true,
      readFile: async () => fileContent,
      fileExists: async () => true,
      getChangedFiles: async () => ['src/a.test.ts'],
      getDiff: async () => diff,
    } as unknown as AuditContext;

    const result = await aspect.run(context);
    expect(result.details).toContain('1 assertion(s) on changed lines');
  });

  it('should detect tests mutating module-level state', async () => {
    const context = mockContext(['src/a.test.ts'], {
      'src/a.test.ts': [
        'let counter = 0;',
        "it('increments', () => {",
        '  counter = counter + 1;',
        '  expect(counter).toBe(1);',
        '});',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('order-dependent'))).toBe(true);
  });

  it('should flag low assertion density in PR mode', async () => {
    const changedSourceLines = Array.from(
      { length: 150 },
      (_, index) => `+const value${index.toString()} = ${index.toString()};`,
    ).join('\n');
    const diff = [
      'diff --git a/src/big.ts b/src/big.ts',
      '--- a/src/big.ts',
      '+++ b/src/big.ts',
      '@@ -1,0 +1,150 @@',
      changedSourceLines,
      'diff --git a/src/big.test.ts b/src/big.test.ts',
      '--- a/src/big.test.ts',
      '+++ b/src/big.test.ts',
      '@@ -1,0 +1,3 @@',
      "+it('works', () => {",
      '+  expect(value0).toBe(0);',
      '+});',
    ].join('\n');

    const context = {
      projectRoot: '/test',
      files: ['src/big.ts', 'src/big.test.ts'],
      isPullRequestMode: true,
      readFile: async () => "it('works', () => {\n  expect(value0).toBe(0);\n});",
      fileExists: async () => true,
      getChangedFiles: async () => ['src/big.ts', 'src/big.test.ts'],
      getDiff: async () => diff,
    } as unknown as AuditContext;

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Low assertion density'))).toBe(
      true,
    );
  });

  it('should only report findings on changed lines in PR mode', async () => {
    const fileContent = [
      "it('untouched', () => {",
      '  doSomething();',
      '});',
      "it('touched', () => {",
      '  doSomethingElse();',
      '});',
    ].join('\n');
    const diff = [
      'diff --git a/src/a.test.ts b/src/a.test.ts',
      '--- a/src/a.test.ts',
      '+++ b/src/a.test.ts',
      '@@ -3,0 +4,3 @@',
      "+it('touched', () => {",
      '+  doSomethingElse();',
      '+});',
    ].join('\n');

    const context = {
      projectRoot: '/test',
      files: ['src/a.test.ts'],
      isPullRequestMode: true,
      readFile: async () => fileContent,
      fileExists: async () => true,
      getChangedFiles: async () => ['src/a.test.ts'],
      getDiff: async () => diff,
    } as unknown as AuditContext;

    const result = await aspect.run(context);
    const noAssertionIssues = result.issues.filter((issue) =>
      issue.message.includes('no assertions'),
    );
    expect(noAssertionIssues).toHaveLength(1);
    expect(noAssertionIssues[0]?.message).toContain('touched');
  });
});
