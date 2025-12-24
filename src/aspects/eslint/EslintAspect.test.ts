import { describe, it, expect } from 'vitest';

import { EslintAspect } from './EslintAspect';
import { type AuditContext } from '../../types';

describe('EslintAspect', () => {
  const aspect = new EslintAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    execOutput = '',
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: async (path: string) => Promise.resolve(Boolean(fileContentMap[path])),
      execCommand: async () => {
        if (execOutput.includes('problem')) {
          const error = new Error('Command failed');
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any
          (error as any).stdout = execOutput;
          return Promise.reject(error);
        }
        return Promise.resolve(execOutput);
      },
    }) as unknown as AuditContext;

  it('should return 0 score if eslint config is missing', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('Missing ESLint configuration');
  });

  it('should return 100 score if eslint config exists and no errors', async () => {
    const context = mockContext(['.eslintrc.js'], { '.eslintrc.js': '{}' }, '');
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('passing');
  });

  it('should deduct points for eslint errors', async () => {
    const context = mockContext(
      ['.eslintrc.js'],
      { '.eslintrc.js': '{}' },
      '✖ 5 problems (5 errors, 0 warnings)',
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toBe('ESLint issues found');
    expect(result.issues[0]?.details).toContain('Found 5 errors and 0 warnings');
  });
});
