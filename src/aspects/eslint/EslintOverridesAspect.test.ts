import { describe, it, expect } from 'vitest';

import { EslintOverridesAspect } from './EslintOverridesAspect';
import { type AuditContext } from '../../types';

describe('EslintOverridesAspect', () => {
  const aspect = new EslintOverridesAspect();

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

  it('should detect eslint-disable (critical)', async () => {
    const context = mockContext(['src/file.ts'], {
      'src/file.ts': '/* eslint-disable */',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('eslint-disable (all)'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('critical');
  });

  it('should detect eslint-disable-line (high)', async () => {
    const context = mockContext(['src/line.ts'], {
      'src/line.ts': 'const x = any; // eslint-disable-line',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('eslint-disable-line'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('high');
  });

  it('should detect eslint-disable-next-line (medium)', async () => {
    const context = mockContext(['src/next.ts'], {
      'src/next.ts': '// eslint-disable-next-line\nconst x = any;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('eslint-disable-next-line'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('medium');
  });

  it('should ignore test files', async () => {
    const context = mockContext(['src/test.spec.ts'], {
      'src/test.spec.ts': '/* eslint-disable */',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });
});
