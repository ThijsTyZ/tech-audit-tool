import { describe, expect, it } from 'vitest';

import { chunkDiffText, filterDiffToSourceFiles, splitDiffByFile } from './diffContext';

function makeFileDiff(filePath: string, bodyLines: number): string {
  const lines = Array.from({ length: bodyLines }, (_, index) => `+line ${index.toString()}`);
  return [
    `diff --git a/${filePath} b/${filePath}`,
    `--- a/${filePath}`,
    `+++ b/${filePath}`,
    `@@ -1,1 +1,${(bodyLines + 1).toString()} @@`,
    ...lines,
  ].join('\n');
}

describe('splitDiffByFile', () => {
  it('returns an empty array for empty diff text', () => {
    expect(splitDiffByFile('')).toEqual([]);
  });

  it('splits a single-file diff into one entry with the correct path', () => {
    const diff = makeFileDiff('src/a.ts', 2);
    const files = splitDiffByFile(diff);

    expect(files).toHaveLength(1);
    expect(files[0]?.filePath).toBe('src/a.ts');
    expect(files[0]?.diffText).toContain('diff --git a/src/a.ts b/src/a.ts');
    expect(files[0]?.diffText).toContain('+line 0');
  });

  it('splits a multi-file diff into one entry per file, in order', () => {
    const diff = [makeFileDiff('src/a.ts', 1), makeFileDiff('src/b.ts', 1)].join('\n');
    const files = splitDiffByFile(diff);

    expect(files.map((file) => file.filePath)).toEqual(['src/a.ts', 'src/b.ts']);
  });

  it('falls back to the "--- a/" path for a deleted file', () => {
    const diff = [
      'diff --git a/src/removed.ts b/src/removed.ts',
      '--- a/src/removed.ts',
      '+++ /dev/null',
      '@@ -1,1 +0,0 @@',
      '-const gone = 1;',
    ].join('\n');

    const files = splitDiffByFile(diff);

    expect(files).toHaveLength(1);
    expect(files[0]?.filePath).toBe('src/removed.ts');
  });
});

describe('chunkDiffText', () => {
  it('returns an empty array for empty diff text', () => {
    expect(chunkDiffText('', 1000)).toEqual([]);
  });

  it('returns a single chunk when the whole diff fits the budget', () => {
    const diff = [makeFileDiff('src/a.ts', 2), makeFileDiff('src/b.ts', 2)].join('\n');
    const chunks = chunkDiffText(diff, 10_000);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toContain('src/a.ts');
    expect(chunks[0]).toContain('src/b.ts');
  });

  it('splits into multiple chunks at file boundaries when the budget is small', () => {
    const fileA = makeFileDiff('src/a.ts', 20);
    const fileB = makeFileDiff('src/b.ts', 20);
    const diff = [fileA, fileB].join('\n');

    // Budget large enough for exactly one file's diff, not both.
    const chunks = chunkDiffText(diff, fileA.length + 10);

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    expect(chunks[0]).toContain('src/a.ts');
    expect(chunks[0]).not.toContain('src/b.ts');
    expect(chunks[1]).toContain('src/b.ts');
  });

  it('truncates a single file diff that alone exceeds the chunk budget', () => {
    const hugeFile = makeFileDiff('src/huge.ts', 500);
    const chunks = chunkDiffText(hugeFile, 200);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]?.length).toBeLessThanOrEqual(200 + '\n... (diff truncated)'.length);
    expect(chunks[0]).toContain('... (diff truncated)');
  });

  it('keeps each file whole even when a chunk ends up slightly over budget due to a single large file', () => {
    const small = makeFileDiff('src/small.ts', 1);
    const large = makeFileDiff('src/large.ts', 50);
    const diff = [small, large].join('\n');

    const chunks = chunkDiffText(diff, small.length + 10);

    // The large file doesn't fit after the small one, so it starts a new chunk
    // rather than being truncated (truncation only applies when a file alone
    // exceeds the budget).
    expect(chunks[0]).toContain('src/small.ts');
    expect(chunks[0]).not.toContain('src/large.ts');
    const restText = chunks.slice(1).join('\n');
    expect(restText).toContain('src/large.ts');
  });

  it('caps the chunk count and notes the omitted files when maxChunks is given', () => {
    const small = makeFileDiff('src/small.ts', 1);
    const diff = [
      makeFileDiff('src/a.ts', 30),
      makeFileDiff('src/b.ts', 30),
      makeFileDiff('src/c.ts', 30),
      makeFileDiff('src/d.ts', 30),
    ].join('\n');

    const chunks = chunkDiffText(diff, small.length + 10, 2);

    expect(chunks).toHaveLength(2);
    expect(chunks.at(-1)).toContain('more changed files omitted');
  });
});

describe('filterDiffToSourceFiles', () => {
  it('keeps source-code files and drops docs, agent scaffolding and tests', () => {
    const diff = [
      makeFileDiff('src/app/feature.component.ts', 3),
      makeFileDiff('src/app/feature.component.spec.ts', 3),
      makeFileDiff('.claude/skills/foo/SKILL.md', 3),
      makeFileDiff('_bmad-output/notes.md', 3),
      makeFileDiff('CLAUDE.md', 3),
      makeFileDiff('src/app/feature.component.html', 3),
    ].join('\n');

    const filtered = filterDiffToSourceFiles(diff);

    expect(filtered).toContain('src/app/feature.component.ts');
    expect(filtered).toContain('src/app/feature.component.html');
    expect(filtered).not.toContain('feature.component.spec.ts');
    expect(filtered).not.toContain('SKILL.md');
    expect(filtered).not.toContain('_bmad-output');
    expect(filtered).not.toContain('CLAUDE.md');
  });

  it('returns an empty string when nothing source-like changed', () => {
    const diff = [makeFileDiff('README.md', 3), makeFileDiff('docs/guide.md', 3)].join('\n');
    expect(filterDiffToSourceFiles(diff)).toBe('');
  });
});
