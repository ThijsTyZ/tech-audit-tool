import { describe, it, expect } from 'vitest';

import { extractAddedLines } from './unifiedDiff';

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
