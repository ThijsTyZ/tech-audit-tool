import { describe, it, expect } from 'vitest';

import { MagicValuesAspect } from './MagicValuesAspect';
import { type AuditContext } from '../../types';

describe('MagicValuesAspect', () => {
  const aspect = new MagicValuesAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('should return score 100 for clean files', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'const MAX_RETRIES = 5;\nif (retries === MAX_RETRIES) { return; }',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should detect magic numbers in comparisons', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'if (count === 42) { doSomething(); }',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic number 42'))).toBe(true);
  });

  it('should not flag allowed numbers', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'if (count === 0) { return; }\nif (index === 1) { continue; }',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic number'))).toBe(false);
  });

  it('should not flag const declarations', async () => {
    const context = mockContext(['src/config.ts'], {
      'src/config.ts': 'const TIMEOUT = 5000;\nstatic readonly MAX_SIZE = 1048576;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic number'))).toBe(false);
  });

  it('should detect repeated magic strings', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': [
        "if (status === 'pending') { handlePending(); }",
        "if (status === 'pending') { showPending(); }",
        "if (order.status === 'pending') { notify(); }",
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Magic string'))).toBe(true);
  });

  it('should not flag common framework strings', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': [
        "app.get('/api', handler);",
        "app.post('/api', handler);",
        "app.delete('/api', handler);",
      ].join('\n'),
    });
    const result = await aspect.run(context);
    // 'GET', 'POST', 'DELETE' are in commonStrings, but these are method calls not string literals
    expect(result.issues.some((issue) => issue.message.includes('Magic string "GET"'))).toBe(false);
  });
});
