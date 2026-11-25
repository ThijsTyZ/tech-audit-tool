import { describe, it, expect } from 'vitest';

import { CommentedCodeAspect } from './CommentedCodeAspect';
import { type AuditContext } from '../../types';

describe('CommentedCodeAspect', () => {
  const aspect = new CommentedCodeAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
    }) as unknown as AuditContext;

  it('should detect single-line commented code', async () => {
    const context = mockContext(['src/code.ts'], {
      'src/code.ts': '// const x = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message === 'Commented-out code detected');
    expect(issue).toBeDefined();
    expect(issue?.snippet).toContain('// const x = 1;');
  });

  it('should report consecutive commented-out lines once, at the first code line', async () => {
    const context = mockContext(['src/cart.ts'], {
      'src/cart.ts': [
        'export function addItem(items: Array<string>, item: string): Array<string> {',
        '  // const legacyItems = items.filter((entry) => entry !== item);',
        '  // legacyItems.push(item);',
        '  // return legacyItems;',
        '  return [...items, item];',
        '}',
        '// return items.concat(item);',
      ].join('\n'),
    });

    const result = await aspect.run(context);

    expect(result.issues.map((issue) => issue.line)).toEqual([2, 7]);
  });

  it('should report line comments separated by a block comment as separate findings', async () => {
    const context = mockContext(['src/code.ts'], {
      'src/code.ts': ['// const first = 1;', '/* explanation */', '// const second = 2;'].join(
        '\n',
      ),
    });

    const result = await aspect.run(context);

    expect(
      result.issues
        .filter((issue) => issue.message === 'Commented-out code detected')
        .map((issue) => issue.line),
    ).toEqual([1, 3]);
  });

  it('should detect block commented code', async () => {
    const context = mockContext(['src/code.ts'], {
      'src/code.ts': '/*\n  function test() {\n    return true;\n  }\n*/',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find(
      (index) => index.message === 'Block of commented-out code detected',
    );
    expect(issue).toBeDefined();
  });

  it('should ignore documentation comments', async () => {
    const context = mockContext(['src/doc.ts'], {
      'src/doc.ts': '// TODO: Implement feature\n/**\n * Description\n */',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect commented out imports', async () => {
    const context = mockContext(['src/import.ts'], {
      'src/import.ts': '// import { x } from "y";',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toBe('Commented-out code detected');
  });
});
