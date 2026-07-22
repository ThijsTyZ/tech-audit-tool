import { SyntaxKind } from 'ts-morph';
import { describe, expect, it } from 'vitest';

import { disposeSourceFile, getNodeLine, getNodeLineText, parseSourceFile } from './astParser';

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
