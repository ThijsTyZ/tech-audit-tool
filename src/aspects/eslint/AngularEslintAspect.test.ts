import { describe, it, expect } from 'vitest';

import { AngularEslintAspect } from './AngularEslintAspect';
import { type AuditContext } from '../../types';

describe('AngularEslintAspect', () => {
  const aspect = new AngularEslintAspect();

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

  it('should skip non-Angular projects with a perfect score', async () => {
    const context = mockContext(['src/index.ts', 'package.json'], {
      'package.json': JSON.stringify({ dependencies: { react: '^18.0.0' } }),
    });

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toContain('Angular not found');
    expect(result.issues).toHaveLength(0);
  });

  it('should skip when package.json has no @angular/core and no Angular files', async () => {
    const context = mockContext(['src/main.ts'], { 'package.json': '{}' });

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.aspectId).toBe('angular-eslint');
  });
});
