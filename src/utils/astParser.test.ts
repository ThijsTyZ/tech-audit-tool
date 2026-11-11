import { SyntaxKind } from 'ts-morph';
import { describe, expect, it } from 'vitest';

import {
  disposeSourceFile,
  getNodeLine,
  getNodeLineText,
  parseSourceFile,
  runWithSharedParseCache,
} from './astParser';

function assertSourceFile<T>(sourceFile: T | undefined): asserts sourceFile is T {
  if (sourceFile === undefined) {
    throw new Error('Expected parseSourceFile to return a SourceFile');
  }
}

describe('parseSourceFile', () => {
  it('parses valid TypeScript source into a SourceFile', () => {
    const sourceFile = parseSourceFile('example.ts', 'const x = 1;');
    assertSourceFile(sourceFile);
    expect(sourceFile.getFullText()).toBe('const x = 1;');
    disposeSourceFile(sourceFile);
  });

  it('parses TSX content when the path ends with .tsx', () => {
    const sourceFile = parseSourceFile('example.tsx', 'const el = <div>hi</div>;');
    assertSourceFile(sourceFile);

    const jsxElements = sourceFile.getDescendantsOfKind(SyntaxKind.JsxElement);
    expect(jsxElements).toHaveLength(1);
    disposeSourceFile(sourceFile);
  });

  it('never throws for malformed syntax, even when TypeScript recovers a parse tree', () => {
    expect(() => {
      const sourceFile = parseSourceFile('example.ts', 'const x = {{{ not valid @@@');
      if (sourceFile) {
        disposeSourceFile(sourceFile);
      }
    }).not.toThrow();
  });

  it('allows parsing the same file path more than once without colliding', () => {
    const first = parseSourceFile('same-path.ts', 'const a = 1;');
    const second = parseSourceFile('same-path.ts', 'const b = 2;');
    assertSourceFile(first);
    assertSourceFile(second);

    expect(first.getFullText()).toContain('a = 1');
    expect(second.getFullText()).toContain('b = 2');

    disposeSourceFile(first);
    disposeSourceFile(second);
  });
});

describe('runWithSharedParseCache', () => {
  it('returns the same SourceFile for the same content of the same script kind', async () => {
    const { result, stats } = await runWithSharedParseCache(() => {
      const first = parseSourceFile('src/a.ts', 'const a = 1;');
      const second = parseSourceFile('/abs/other/a.ts', 'const a = 1;');
      return Promise.resolve({ first, second });
    });

    expect(result.first).toBeDefined();
    expect(result.second).toBe(result.first);
    expect(stats).toEqual({ hits: 1, misses: 1, uncached: 0 });
  });

  it('parses the same text separately per script kind', async () => {
    const { result } = await runWithSharedParseCache(() =>
      Promise.resolve({
        typescript: parseSourceFile('a.ts', 'const a = 1;'),
        tsx: parseSourceFile('a.tsx', 'const a = 1;'),
      }),
    );

    expect(result.tsx).not.toBe(result.typescript);
  });

  it('keeps a shared file usable after a caller disposes it', async () => {
    const { result } = await runWithSharedParseCache(() => {
      const first = parseSourceFile('a.ts', 'const a = 1;');
      assertSourceFile(first);
      disposeSourceFile(first);
      const second = parseSourceFile('a.ts', 'const a = 1;');
      assertSourceFile(second);
      return Promise.resolve({ isSame: second === first, text: second.getFullText() });
    });

    expect(result).toEqual({ isSame: true, text: 'const a = 1;' });
  });

  it('shares parses across async continuations and timers inside the run', async () => {
    const { result } = await runWithSharedParseCache(async () => {
      const first = parseSourceFile('a.ts', 'const a = 1;');
      const second = await new Promise((resolve) => {
        setTimeout(() => {
          resolve(parseSourceFile('a.ts', 'const a = 1;'));
        }, 1);
      });
      return second === first;
    });

    expect(result).toBe(true);
  });

  it('parses without the cache once the character budget is used up', async () => {
    const { result, stats } = await runWithSharedParseCache(
      () => {
        const first = parseSourceFile('a.ts', 'const a = 1;');
        const second = parseSourceFile('b.ts', 'const bigger = 2;');
        const secondAgain = parseSourceFile('b.ts', 'const bigger = 2;');
        assertSourceFile(second);
        disposeSourceFile(second);
        return Promise.resolve({ first, second, secondAgain });
      },
      { maxCachedCharacters: 15 },
    );

    expect(result.first).toBeDefined();
    expect(result.secondAgain).not.toBe(result.second);
    expect(stats).toEqual({ hits: 0, misses: 1, uncached: 2 });
  });

  it('stops sharing once the run ends, also for work the run started', async () => {
    let parseLater: () => ReturnType<typeof parseSourceFile> = () => undefined;
    const { result: shared } = await runWithSharedParseCache(() => {
      parseLater = (): ReturnType<typeof parseSourceFile> =>
        parseSourceFile('a.ts', 'const a = 1;');
      return Promise.resolve(parseSourceFile('a.ts', 'const a = 1;'));
    });
    assertSourceFile(shared);

    const lateParse = parseLater();
    assertSourceFile(lateParse);
    expect(lateParse).not.toBe(shared);
    disposeSourceFile(lateParse);
    const afterRun = parseSourceFile('a.ts', 'const a = 1;');
    assertSourceFile(afterRun);
    expect(afterRun).not.toBe(shared);
    disposeSourceFile(afterRun);
  });

  it('gives concurrent runs a cache of their own', async () => {
    const [first, second] = await Promise.all([
      runWithSharedParseCache(() => Promise.resolve(parseSourceFile('a.ts', 'const a = 1;'))),
      runWithSharedParseCache(() => Promise.resolve(parseSourceFile('a.ts', 'const a = 1;'))),
    ]);

    expect(first.stats.misses).toBe(1);
    expect(second.stats.misses).toBe(1);
    expect(second.result).not.toBe(first.result);
  });

  it('releases the cache when the work fails', async () => {
    let parseLater: () => ReturnType<typeof parseSourceFile> = () => undefined;
    let shared: ReturnType<typeof parseSourceFile>;

    await expect(
      runWithSharedParseCache(() => {
        shared = parseSourceFile('a.ts', 'const a = 1;');
        parseLater = (): ReturnType<typeof parseSourceFile> =>
          parseSourceFile('a.ts', 'const a = 1;');
        return Promise.reject(new Error('aspect failed'));
      }),
    ).rejects.toThrow('aspect failed');

    assertSourceFile(shared);
    const lateParse = parseLater();
    assertSourceFile(lateParse);
    expect(lateParse).not.toBe(shared);
    disposeSourceFile(lateParse);
  });
});

describe('getNodeLine', () => {
  it('returns the 1-based line number a node starts on', () => {
    const sourceFile = parseSourceFile('example.ts', 'const a = 1;\nconst b = 2;\nconst c = 3;');
    assertSourceFile(sourceFile);

    const numericLiterals = sourceFile.getDescendantsOfKind(SyntaxKind.NumericLiteral);
    expect(numericLiterals.map((node) => getNodeLine(node))).toEqual([1, 2, 3]);
    disposeSourceFile(sourceFile);
  });
});

describe('getNodeLineText', () => {
  it('returns the trimmed text of the line a node starts on', () => {
    const sourceFile = parseSourceFile('example.ts', '  if (count === 42) { doSomething(); }');
    assertSourceFile(sourceFile);

    const [numericLiteral] = sourceFile.getDescendantsOfKind(SyntaxKind.NumericLiteral);
    if (!numericLiteral) {
      throw new Error('Expected a numeric literal node');
    }

    expect(getNodeLineText(numericLiteral)).toBe('if (count === 42) { doSomething(); }');
    disposeSourceFile(sourceFile);
  });
});
