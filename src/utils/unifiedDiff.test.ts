import { describe, it, expect } from 'vitest';

import { extractAddedLines, extractChangedLineRangesByFile } from './unifiedDiff';

describe('extractAddedLines', () => {
  it('should return added lines with their new-file line numbers', () => {
    const diff = [
      'diff --git a/src/example.ts b/src/example.ts',
      'index 0000000..1111111 100644',
      '--- a/src/example.ts',
      '+++ b/src/example.ts',
      '@@ -10,4 +10,5 @@ export function example(): string {',
      '  const first = 1;',
      '-  const removed = 2;',
      '+  const added = 3;',
      '+  const alsoAdded = 4;',
      '  const last = 5;',
    ].join('\n');

    expect(extractAddedLines(diff)).toEqual([
      { lineNumber: 11, content: '  const added = 3;' },
      { lineNumber: 12, content: '  const alsoAdded = 4;' },
    ]);
  });

  it('should track line numbers across multiple hunks', () => {
    const diff = [
      '@@ -1,2 +1,2 @@',
      '-const before = 1;',
      '+const after = 1;',
      ' const unchanged = 2;',
      '@@ -20,2 +20,3 @@',
      ' const context = 3;',
      '+const inserted = 4;',
    ].join('\n');

    expect(extractAddedLines(diff)).toEqual([
      { lineNumber: 1, content: 'const after = 1;' },
      { lineNumber: 21, content: 'const inserted = 4;' },
    ]);
  });

  it('should skip file headers, removed lines and no-newline markers', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1 +1 @@',
      '-const old = 1;',
      '+const fresh = 1;',
      String.raw`\ No newline at end of file`,
    ].join('\n');

    expect(extractAddedLines(diff)).toEqual([{ lineNumber: 1, content: 'const fresh = 1;' }]);
  });

  it('should return an empty array for empty diff text', () => {
    expect(extractAddedLines('')).toEqual([]);
  });
});

describe('extractChangedLineRangesByFile', () => {
  it('should coalesce consecutive added lines into ranges per file', () => {
    const diff = [
      'diff --git a/src/first.ts b/src/first.ts',
      '--- a/src/first.ts',
      '+++ b/src/first.ts',
      '@@ -10,4 +10,6 @@',
      '  const context = 1;',
      '+  const added = 2;',
      '+  const alsoAdded = 3;',
      '  const middle = 4;',
      '+  const separate = 5;',
      'diff --git a/src/second.ts b/src/second.ts',
      '--- a/src/second.ts',
      '+++ b/src/second.ts',
      '@@ -1 +1 @@',
      '-const old = 1;',
      '+const fresh = 1;',
    ].join('\n');

    const ranges = extractChangedLineRangesByFile(diff);
    expect(ranges.get('src/first.ts')).toEqual([
      { start: 11, end: 12 },
      { start: 14, end: 14 },
    ]);
    expect(ranges.get('src/second.ts')).toEqual([{ start: 1, end: 1 }]);
  });

  it('should track ranges across multiple hunks of the same file', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,2 +1,2 @@',
      '-const before = 1;',
      '+const after = 1;',
      ' const unchanged = 2;',
      '@@ -20,2 +21,3 @@',
      ' const context = 3;',
      '+const inserted = 4;',
    ].join('\n');

    expect(extractChangedLineRangesByFile(diff).get('a.ts')).toEqual([
      { start: 1, end: 1 },
      { start: 22, end: 22 },
    ]);
  });

  it('should skip deleted files', () => {
    const diff = [
      'diff --git a/gone.ts b/gone.ts',
      '--- a/gone.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-const first = 1;',
      '-const second = 2;',
    ].join('\n');

    expect(extractChangedLineRangesByFile(diff).size).toBe(0);
  });

  it('should not treat an added line starting with ++ as a file header', () => {
    const diff = [
      'diff --git a/a.md b/a.md',
      '--- a/a.md',
      '+++ b/a.md',
      '@@ -1 +1,2 @@',
      ' text',
      '+++ b/definitely-not-a-header',
    ].join('\n');

    const ranges = extractChangedLineRangesByFile(diff);
    expect([...ranges.keys()]).toEqual(['a.md']);
    expect(ranges.get('a.md')).toEqual([{ start: 2, end: 2 }]);
  });

  it('should return an empty map for empty diff text', () => {
    expect(extractChangedLineRangesByFile('').size).toBe(0);
  });
});
