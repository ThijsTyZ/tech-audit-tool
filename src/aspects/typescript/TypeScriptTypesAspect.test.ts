import { describe, it, expect } from 'vitest';

import { TypeScriptTypesAspect } from './TypeScriptTypesAspect';
import { type AuditContext } from '../../types';

describe('TypeScriptTypesAspect', () => {
  const aspect = new TypeScriptTypesAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: async (path: string) => Promise.resolve(Boolean(fileContentMap[path])),
    }) as unknown as AuditContext;

  it('should detect usage of "any" type', async () => {
    const context = mockContext(['src/any.ts'], {
      'src/any.ts': 'function(x: any) {}',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('"any" type detected'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('high');
  });

  it('should detect usage of "Function" type', async () => {
    const context = mockContext(['src/func.ts'], {
      'src/func.ts': 'let f: Function;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('"Function" type detected'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('medium');
  });

  it('should detect usage of "object" type', async () => {
    const context = mockContext(['src/obj.ts'], {
      'src/obj.ts': 'const o: object = {};',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('"object" type detected'));
    expect(issue).toBeDefined();
  });

  it('should ignore safe types', async () => {
    const context = mockContext(['src/ok.ts'], {
      'src/ok.ts': 'const s: string = "hello";',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });
});
