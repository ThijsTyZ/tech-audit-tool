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
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      execCommand: async () => {
        if (execOutput.includes('problem')) {
          const error = new Error('Command failed');
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any
          (error as any).stdout = execOutput;
          throw error;
        }
        return execOutput;
      },
      execCommandWithArgs: async () => {
        if (execOutput.includes('problem')) {
          const error = new Error('Command failed');
          // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access, @typescript-eslint/no-explicit-any
          (error as any).stdout = execOutput;
          throw error;
        }
        return execOutput;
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
      JSON.stringify([
        {
          filePath: '/path/to/file.js',
          messages: [
            { ruleId: 'rule-1', severity: 2, message: 'Error 1' },
            { ruleId: 'rule-2', severity: 2, message: 'Error 2' },
            { ruleId: 'rule-3', severity: 2, message: 'Error 3' },
            { ruleId: 'rule-4', severity: 2, message: 'Error 4' },
            { ruleId: 'rule-5', severity: 2, message: 'Error 5' },
          ],
          errorCount: 5,
          warningCount: 0,
        },
      ]),
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toBe('ESLint issues found');
    expect(result.issues[0]?.details).toContain('Found 5 errors and 0 warnings');
  });
});
