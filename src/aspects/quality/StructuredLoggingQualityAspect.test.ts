import { describe, it, expect } from 'vitest';

import { StructuredLoggingQualityAspect } from './StructuredLoggingQualityAspect';
import { type AuditContext } from '../../types';

describe('StructuredLoggingQualityAspect', () => {
  const aspect = new StructuredLoggingQualityAspect();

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

  it('flags console.log left in production code and PII logged alongside it', async () => {
    const context = mockContext(['src/api/users.ts'], {
      'src/api/users.ts': [
        'export function logUser(user) {',
        "  console.log('User logged in: ' + user.email);",
        '  return user;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);

    const consoleIssue = result.issues.find((issue) =>
      issue.message.includes('console.log left in production code'),
    );
    expect(consoleIssue?.line).toBe(2);

    const piiIssue = result.issues.find((issue) => issue.message.includes('Possible PII field'));
    expect(piiIssue?.line).toBe(2);

    expect(result.score).toBeLessThan(100);
  });

  it('flags console.warn/error only when a structured logger is available', async () => {
    const withLogger = mockContext(['src/api/orders.ts', 'package.json'], {
      'src/api/orders.ts': [
        'export function logOrder(order) {',
        "  console.warn('order flagged: ' + order.id);",
        '}',
      ].join('\n'),
      'package.json': JSON.stringify({ dependencies: { winston: '^3.0.0' } }),
    });

    const withLoggerResult = await aspect.run(withLogger);
    expect(
      withLoggerResult.issues.some((issue) =>
        issue.message.includes('used despite a structured logger being available'),
      ),
    ).toBe(true);

    const withoutLogger = mockContext(['src/api/orders.ts'], {
      'src/api/orders.ts': [
        'export function logOrder(order) {',
        "  console.warn('order flagged: ' + order.id);",
        '}',
      ].join('\n'),
    });

    const withoutLoggerResult = await aspect.run(withoutLogger);
    expect(withoutLoggerResult.issues).toHaveLength(0);
  });

  it('does not flag console usage in CLI-context files', async () => {
    const context = mockContext(['src/bin/cli.ts'], {
      'src/bin/cli.ts': ['#!/usr/bin/env node', "console.log('Starting CLI...');"].join('\n'),
    });

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
  });

  it('flags a server handler that logs without a correlation/request ID', async () => {
    const context = mockContext(['src/api/handler.ts'], {
      'src/api/handler.ts': [
        "app.get('/users/:id', (req, res) => {",
        "  logger.info('fetching user');",
        '  res.json({});',
        '});',
      ].join('\n'),
    });

    const result = await aspect.run(context);

    expect(
      result.issues.some((issue) =>
        issue.message.includes('logs without a correlation/request ID'),
      ),
    ).toBe(true);
  });

  it('does not flag a server handler that already includes a correlation ID', async () => {
    const context = mockContext(['src/api/handler.ts'], {
      'src/api/handler.ts': [
        "app.get('/users/:id', (req, res) => {",
        "  logger.info('fetching user', { requestId: req.id });",
        '  res.json({});',
        '});',
      ].join('\n'),
    });

    const result = await aspect.run(context);

    expect(
      result.issues.some((issue) =>
        issue.message.includes('logs without a correlation/request ID'),
      ),
    ).toBe(false);
  });

  describe('pull request mode', () => {
    const mockPrContext = (
      files: Array<string>,
      fileContentMap: Record<string, string>,
      diff: string,
    ): AuditContext =>
      ({
        projectRoot: '/test',
        files: [],
        isPullRequestMode: true,
        readFile: async (path: string) => fileContentMap[path] ?? '',
        fileExists: async () => false,
        getChangedFiles: async () => files,
        getDiff: async () => diff,
      }) as unknown as AuditContext;

    it('only reports console issues within the changed line ranges, using real file line numbers', async () => {
      const content = [
        'function old() {',
        "  console.log('old debug');",
        '}',
        '',
        'function fresh(user) {',
        "  console.log('fresh debug: ' + user.email);",
        '}',
      ].join('\n');

      const diff = [
        'diff --git a/src/queries.ts b/src/queries.ts',
        '--- a/src/queries.ts',
        '+++ b/src/queries.ts',
        '@@ -4,0 +5,3 @@',
        '+function fresh(user) {',
        "+  console.log('fresh debug: ' + user.email);",
        '+}',
      ].join('\n');

      const context = mockPrContext(['src/queries.ts'], { 'src/queries.ts': content }, diff);
      const result = await aspect.run(context);

      expect(result.issues.every((issue) => issue.line === 6)).toBe(true);
      expect(result.issues.some((issue) => issue.message.includes('console.log'))).toBe(true);
      expect(result.issues.some((issue) => issue.message.includes('Possible PII field'))).toBe(
        true,
      );
    });
  });
});
