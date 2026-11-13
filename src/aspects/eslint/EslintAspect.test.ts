import { describe, it, expect } from 'vitest';

import { EslintAspect } from './EslintAspect';
import {
  createFakeAuditContext,
  exited,
  failedToRun,
  type FakeCommandOutcome,
} from '../../testUtils/fakeAuditContext';
import { type AuditContext } from '../../types';

describe('EslintAspect', () => {
  const aspect = new EslintAspect();

  /** A project where `npx eslint` ends with `lintOutcome`, like ESLint itself would. */
  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    lintOutcome: FakeCommandOutcome = '[]',
  ): AuditContext =>
    createFakeAuditContext({
      files,
      fileContents: fileContentMap,
      commands: (_command, commandArguments) =>
        commandArguments.includes('--print-config') ? '{}' : lintOutcome,
    });

  it('should return 0 score if eslint config is missing', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('Missing ESLint configuration');
  });

  it('should return 100 score if eslint config exists and no errors', async () => {
    const context = mockContext(['.eslintrc.js'], { '.eslintrc.js': '{}' });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('passing');
  });

  it('should deduct points for eslint errors', async () => {
    const context = mockContext(
      ['.eslintrc.js'],
      { '.eslintrc.js': '{}' },
      // ESLint exits with 1 when it finds errors.
      exited(
        1,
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
      ),
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toBe('ESLint issues found');
    expect(result.issues[0]?.details).toContain('Found 5 errors and 0 warnings');
  });

  it('should report ESLint that cannot start instead of calling it passing', async () => {
    const context = mockContext(
      ['.eslintrc.js'],
      { '.eslintrc.js': '{}' },
      failedToRun('spawn npx ENOENT'),
    );

    const result = await aspect.run(context);
    expect(result.score).toBe(90);
    expect(result.issues[0]).toMatchObject({
      message: 'Could not run ESLint',
      details: 'spawn npx ENOENT',
      isExecutionFailure: true,
    });
  });

  it('should report a configuration error that ESLint exits on', async () => {
    const context = mockContext(
      ['.eslintrc.js'],
      { '.eslintrc.js': '{}' },
      exited(2, '', 'Oops! Something went wrong!'),
    );

    const result = await aspect.run(context);
    expect(result.score).toBe(90);
    expect(result.issues[0]?.details).toBe('Oops! Something went wrong!');
  });
});
