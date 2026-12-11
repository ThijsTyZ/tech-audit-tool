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
      readFile: (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: (path: string) => Promise.resolve(Boolean(fileContentMap[path])),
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

  it('should detect "any" on a line that also holds a string literal', async () => {
    const context = mockContext(['src/any.ts'], {
      'src/any.ts': "function label(value: any, prefix = 'id'): string {",
    });

    const result = await aspect.run(context);

    expect(result.issues.map((issue) => issue.message)).toEqual(['Usage of "any" type detected']);
  });

  it('should ignore a type annotation inside a string literal', async () => {
    const context = mockContext(['src/doc.ts'], {
      'src/doc.ts': "const hint = 'declare it as value: any to opt out';",
    });

    const result = await aspect.run(context);

    expect(result.issues).toEqual([]);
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

  it('records the unsafe type counts as metrics', async () => {
    const context = mockContext(['src/types.ts'], {
      'src/types.ts': 'let a: any;\nlet b: any;\nlet c: object;\nlet d: Function;',
    });

    const result = await aspect.run(context);

    expect(result.metrics).toEqual({ anyTypes: 2, objectTypes: 1, functionTypes: 1 });
  });
});
