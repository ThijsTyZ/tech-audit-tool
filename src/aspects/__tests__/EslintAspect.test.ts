import { describe, it, expect } from 'vitest';
import { EslintAspect } from '../EslintAspect';
import { AuditContext } from '../../types';

describe('EslintAspect', () => {
  const aspect = new EslintAspect();

  const mockContext = (files: string[], fileContentMap: Record<string, string>, execOutput: string = ''): AuditContext => ({
    projectRoot: '/test',
    files,
    readFile: async (path: string) => fileContentMap[path] || '',
    fileExists: async (path: string) => !!fileContentMap[path],
    execCommand: async () => {
      if (execOutput.includes('problem')) {
        const error: any = new Error('Command failed');
        error.stdout = execOutput;
        throw error;
      }
      return execOutput;
    },
  } as any);

  it('should return 0 score if eslint config is missing', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0].message).toBe('Missing ESLint configuration');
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
      '✖ 5 problems (5 errors, 0 warnings)'
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].message).toBe('ESLint issues found');
    expect(result.issues[0].details).toContain('Found 5 ESLint issues');
  });
});
