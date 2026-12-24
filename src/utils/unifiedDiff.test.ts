import { describe, it, expect } from 'vitest';

import {
  extractAddedLines,
  extractChangedLineRangesByFile,
  extractHunksByFile,
  parseDiffFileChanges,
  revertHunks,
} from './unifiedDiff';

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

describe('parseDiffFileChanges', () => {
  it('should report added, deleted and modified files with their line counts', () => {
    const diff = [
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1,2 @@',
      '+const a = 1;',
      '+const b = 2;',
      'diff --git a/src/gone.ts b/src/gone.ts',
      'deleted file mode 100644',
      '--- a/src/gone.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-const c = 3;',
      'diff --git a/src/kept.ts b/src/kept.ts',
      '--- a/src/kept.ts',
      '+++ b/src/kept.ts',
      '@@ -1,2 +1,2 @@',
      '-const d = 4;',
      '+const d = 5;',
      ' const e = 6;',
    ].join('\n');

    expect(parseDiffFileChanges(diff)).toEqual([
      { filePath: 'src/new.ts', status: 'added', added: 2, deleted: 0 },
      { filePath: 'src/gone.ts', status: 'deleted', added: 0, deleted: 1 },
      { filePath: 'src/kept.ts', status: 'modified', added: 1, deleted: 1 },
    ]);
  });

  it('should report renames with the previous path', () => {
    const diff = [
      'diff --git a/src/old.ts b/src/new.ts',
      'similarity index 95%',
      'rename from src/old.ts',
      'rename to src/new.ts',
      '--- a/src/old.ts',
      '+++ b/src/new.ts',
      '@@ -1,1 +1,1 @@',
      '-const a = 1;',
      '+const a = 2;',
    ].join('\n');

    expect(parseDiffFileChanges(diff)).toEqual([
      {
        filePath: 'src/new.ts',
        previousPath: 'src/old.ts',
        status: 'renamed',
        added: 1,
        deleted: 1,
      },
    ]);
  });

  it('should not count diff metadata lines as content', () => {
    const diff = [
      'diff --git a/a.md b/a.md',
      '--- a/a.md',
      '+++ b/a.md',
      '@@ -1 +1,2 @@',
      ' text',
      '+added',
    ].join('\n');

    expect(parseDiffFileChanges(diff)).toEqual([
      { filePath: 'a.md', status: 'modified', added: 1, deleted: 0 },
    ]);
  });

  it('should count content lines that themselves start with +++ or ---', () => {
    const diff = [
      'diff --git a/doc.md b/doc.md',
      '--- a/doc.md',
      '+++ b/doc.md',
      '@@ -1,3 +1,3 @@',
      // A deleted `---` (e.g. YAML front matter) is written as `----`,
      // and an added `++ b/x` as `+++ b/x` — both are content, not headers.
      '----',
      '--- a/not-a-header',
      '+++ b/not-a-header',
      '++++',
    ].join('\n');

    expect(parseDiffFileChanges(diff)).toEqual([
      { filePath: 'doc.md', status: 'modified', added: 2, deleted: 2 },
    ]);
  });

  it('should ignore the no-newline annotation', () => {
    const diff = [
      'diff --git a/a.txt b/a.txt',
      '--- a/a.txt',
      '+++ b/a.txt',
      '@@ -1 +1 @@',
      '-old',
      String.raw`\ No newline at end of file`,
      '+new',
      String.raw`\ No newline at end of file`,
    ].join('\n');

    expect(parseDiffFileChanges(diff)).toEqual([
      { filePath: 'a.txt', status: 'modified', added: 1, deleted: 1 },
    ]);
  });

  it('should keep counting across multiple hunks in one file', () => {
    const diff = [
      'diff --git a/a.ts b/a.ts',
      '--- a/a.ts',
      '+++ b/a.ts',
      '@@ -1,2 +1,2 @@',
      '-const a = 1;',
      '+const a = 2;',
      '@@ -10,2 +10,2 @@',
      '-const b = 3;',
      '+const b = 4;',
    ].join('\n');

    expect(parseDiffFileChanges(diff)).toEqual([
      { filePath: 'a.ts', status: 'modified', added: 2, deleted: 2 },
    ]);
  });

  it('should return an empty list for empty diff text', () => {
    expect(parseDiffFileChanges('')).toEqual([]);
  });
});

describe('extractHunksByFile and revertHunks', () => {
  const current = ['one', 'TWO', 'three', 'four', 'five', 'added'].join('\n');
  const diff = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- a/src/a.ts',
    '+++ b/src/a.ts',
    '@@ -1,3 +1,3 @@',
    ' one',
    '-two',
    '+TWO',
    ' three',
    '@@ -5,1 +5,2 @@',
    ' five',
    '+added',
    String.raw`\ No newline at end of file`,
    'diff --git a/src/gone.ts b/src/gone.ts',
    '--- a/src/gone.ts',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-removed',
    '',
  ].join('\n');

  it('groups hunks per new-tree path and skips deleted files', () => {
    const hunks = extractHunksByFile(diff);
    expect([...hunks.keys()]).toEqual(['src/a.ts']);
    expect(hunks.get('src/a.ts')).toEqual([
      { newStart: 1, lines: [' one', '-two', '+TWO', ' three'] },
      { newStart: 5, lines: [' five', '+added'] },
    ]);
  });

  it('rebuilds the previous version of a file', () => {
    const hunks = extractHunksByFile(diff).get('src/a.ts') ?? [];
    expect(revertHunks(current, hunks)).toBe(['one', 'two', 'three', 'four', 'five'].join('\n'));
  });

  it('restores deleted lines after the line a deletion-only hunk names', () => {
    const header = ['diff --git a/d.ts b/d.ts', '--- a/d.ts', '+++ b/d.ts'];
    const middle = extractHunksByFile([...header, '@@ -2 +1,0 @@', '-B'].join('\n')).get('d.ts');
    expect(revertHunks('A\nC', middle ?? [])).toBe('A\nB\nC');
    const top = extractHunksByFile([...header, '@@ -1 +0,0 @@', '-A'].join('\n')).get('d.ts');
    expect(revertHunks('B\nC', top ?? [])).toBe('A\nB\nC');
  });

  it('rebuilds an empty previous version for an added file', () => {
    const added = ['diff --git a/n.ts b/n.ts', '--- /dev/null', '+++ b/n.ts', '@@ -0,0 +1,2 @@'];
    const hunks = extractHunksByFile([...added, '+a', '+b'].join('\n')).get('n.ts') ?? [];
    expect(revertHunks('a\nb', hunks)).toBe('');
  });
});
