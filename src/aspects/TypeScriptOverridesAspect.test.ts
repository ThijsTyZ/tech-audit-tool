import { describe, it, expect } from 'vitest';

import { TypeScriptOverridesAspect } from './TypeScriptOverridesAspect';
import { type AuditContext } from '../types';

describe('TypeScriptOverridesAspect', () => {
  const aspect = new TypeScriptOverridesAspect();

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

  it('should detect @ts-ignore and provide context', async () => {
    const context = mockContext(['src/bad.ts'], {
      'src/bad.ts': `
        // @ts-ignore
        const x: number = "string";
      `,
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues[0];
    expect(issue).toBeDefined();
    if (issue) {
      expect(issue.severity).toBe('critical');
      expect(issue.message).toContain('@ts-ignore');
      expect(issue.line).toBe(2);
      expect(issue.details).toContain('Line 2: // @ts-ignore');
      expect(issue.details).toContain('Line 3: const x: number = "string";');
    }
  });

  it('should detect @ts-expect-error', async () => {
    const context = mockContext(['src/expect.ts'], {
      'src/expect.ts': '// @ts-expect-error\nconst y = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('@ts-expect-error');
  });

  it('should detect @ts-nocheck', async () => {
    const context = mockContext(['src/nocheck.ts'], {
      'src/nocheck.ts': '// @ts-nocheck\nconst z = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('@ts-nocheck');
  });
});
