import { describe, it, expect } from 'vitest';

import { ComplexityAspect } from './ComplexityAspect';
import { type AuditContext } from '../../types';

describe('ComplexityAspect', () => {
  const aspect = new ComplexityAspect();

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

  it('should detect files with > 600 lines (critical)', async () => {
    const longContent = Array(601).fill('code').join('\n');
    const context = mockContext(['src/long.ts'], {
      'src/long.ts': longContent,
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.severity).toBe('high');
    expect(result.issues[0]?.message).toContain('> 600 lines');
  });

  it('should detect files with > 300 lines (warning)', async () => {
    const mediumContent = Array(301).fill('code').join('\n');
    const context = mockContext(['src/medium.ts'], {
      'src/medium.ts': mediumContent,
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    // Score penalty for 300 lines is smaller, but let's just check issue existence
    const issue = result.issues.find((index) => index.message.includes('> 300 lines'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('medium');
  });

  it('should return 100 score for small files', async () => {
    const smallContent = Array(50).fill('code').join('\n');
    const context = mockContext(['src/small.ts'], {
      'src/small.ts': smallContent,
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });
});
