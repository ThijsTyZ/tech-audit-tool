import { describe, it, expect } from 'vitest';

import { TestCoverageAspect } from './TestCoverageAspect';
import { type AuditContext } from '../../types';

describe('TestCoverageAspect', () => {
  const aspect = new TestCoverageAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: async (path: string) =>
        Promise.resolve(fileContentMap[path] !== undefined || files.includes(path)),
    }) as unknown as AuditContext;

  it('should return medium issues if test script found but no coverage report', async () => {
    const context = mockContext(['package.json'], {
      'package.json': JSON.stringify({ scripts: { test: 'vitest' } }),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toContain('Test script found but coverage not configured');
    expect(result.issues[0]?.severity).toBe('medium');
  });

  it('should parse jest coverage report (json-summary)', async () => {
    const context = mockContext(['vitest.config.ts', 'coverage/coverage-summary.json'], {
      'vitest.config.ts': '{}',
      'coverage/coverage-summary.json': JSON.stringify({
        total: {
          lines: { total: 100, covered: 85, pct: 85 },
          statements: { total: 100, covered: 85, pct: 85 },
          functions: { total: 100, covered: 85, pct: 85 },
          branches: { total: 100, covered: 85, pct: 85 },
        },
      }),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(85);
    expect(result.details).toContain('85');
  });

  it('should penalize low coverage', async () => {
    const context = mockContext(['vitest.config.ts', 'coverage/coverage-summary.json'], {
      'vitest.config.ts': '{}',
      'coverage/coverage-summary.json': JSON.stringify({
        total: {
          lines: { total: 100, covered: 40, pct: 40 },
          statements: { total: 100, covered: 40, pct: 40 },
          functions: { total: 100, covered: 40, pct: 40 },
          branches: { total: 100, covered: 40, pct: 40 },
        },
      }),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(40);
    const issue = result.issues.find((index) => index.message.includes('Test coverage is low'));
    expect(issue).toBeDefined();
  });

  it('should return 0 score and issue if no test runner found', async () => {
    const context = mockContext(['package.json'], { 'package.json': '{}' });
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('No test script found');
  });
});
