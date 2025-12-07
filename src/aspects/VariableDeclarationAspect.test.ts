import { describe, it, expect } from 'vitest';

import { VariableDeclarationAspect } from './VariableDeclarationAspect';
import { type AuditContext } from '../types';

describe('VariableDeclarationAspect', () => {
  const aspect = new VariableDeclarationAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: async (path: string) => Promise.resolve(Boolean(fileContentMap[path])),
    }) as unknown as AuditContext;

  it('should detect "var" usage', async () => {
    const context = mockContext(['src/legacy.js'], {
      'src/legacy.js': 'var x = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('Prefer `const` or `let` over `var`');
  });

  it('should detect "let" usage', async () => {
    const context = mockContext(['src/modern.ts'], {
      'src/modern.ts': 'let x = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('Prefer `const` over `let`');
  });

  it('should detect negative variable names', async () => {
    const context = mockContext(['src/negative.ts'], {
      'src/negative.ts': 'const noImage = false;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('Negative naming detected'));
    expect(issue).toBeDefined();
    expect(issue?.message).toContain('"noImage"');
  });

  it('should detect negative function names', async () => {
    const context = mockContext(['src/funcs.ts'], {
      'src/funcs.ts': 'function notReady() { return true; }',
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((index) => index.message.includes('Negative naming detected'));
    expect(issue).toBeDefined();
    expect(issue?.message).toContain('"notReady"');
  });

  it('should ignore positive names', async () => {
    const context = mockContext(['src/good.ts'], {
      'src/good.ts': 'const hasImage = true; function isReady() {}',
    });

    const result = await aspect.run(context);
    const negativeIssues = result.issues.filter((index) =>
      index.message.includes('Negative naming detected'),
    );
    expect(negativeIssues).toHaveLength(0);
  });
});
