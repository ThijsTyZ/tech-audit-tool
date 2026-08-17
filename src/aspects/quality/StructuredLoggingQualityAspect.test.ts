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

  it('flags any console method (including console.table) when a structured logger is available, but only debug-level methods otherwise', async () => {
    const withLogger = mockContext(['src/api/orders.ts', 'package.json'], {
      'src/api/orders.ts': [
        'export function logOrder(order) {',
        "  console.warn('order flagged: ' + order.id);",
        '  console.table(order);',
        '}',
      ].join('\n'),
      'package.json': JSON.stringify({ dependencies: { winston: '^3.0.0' } }),
    });

    const withLoggerResult = await aspect.run(withLogger);
    expect(
      withLoggerResult.issues.some((issue) => issue.message.includes('console.warn used despite')),
    ).toBe(true);
    expect(
      withLoggerResult.issues.some((issue) => issue.message.includes('console.table used despite')),
    ).toBe(true);

    const withoutLogger = mockContext(['src/api/orders.ts'], {
      'src/api/orders.ts': [
        'export function logOrder(order) {',
        "  console.warn('order flagged: ' + order.id);",
        '  console.table(order);',
        '}',
      ].join('\n'),
    });

    const withoutLoggerResult = await aspect.run(withoutLogger);
    expect(withoutLoggerResult.issues).toHaveLength(0);
  });

  it('detects camelCase token/secret fields (refreshToken, clientSecret) as PII', async () => {
    const context = mockContext(['src/api/auth.ts'], {
      'src/api/auth.ts': [
        'export function logAuth(session) {',
        "  logger.info('session created', { refreshToken: session.refreshToken });",
        "  logger.info('client', { clientSecret: session.clientSecret });",
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const piiIssues = result.issues.filter((issue) => issue.message.includes('Possible PII'));
    expect(piiIssues).toHaveLength(2);
  });

  it('does not flag console usage in CLI-context files', async () => {
    const context = mockContext(['src/bin/cli.ts'], {
      'src/bin/cli.ts': ['#!/usr/bin/env node', "console.log('Starting CLI...');"].join('\n'),
    });

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
  });

  it('does not mistake console.log inside a comment or a string literal for a real call', async () => {
    const context = mockContext(['src/api/users.ts'], {
      'src/api/users.ts': [
        'export function logUser(user) {',
        "  // console.log('debug: ' + user.email);",
        '  const example = "console.log(user.email)";',
        '  return user;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
  });

  it('finds PII passed a few lines into a multi-line log call and reports its own line', async () => {
    const context = mockContext(['src/api/users.ts'], {
      'src/api/users.ts': [
        'function logUser(user) {',
        '  logger.info({',
        '    userId: user.id,',
        '    email: user.email,',
        '  });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);

    const piiIssue = result.issues.find((issue) => issue.message.includes('Possible PII field'));
    expect(piiIssue?.line).toBe(4);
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

  it('does not flag a server handler that already includes a correlation ID (req.id)', async () => {
    const context = mockContext(['src/api/handler.ts'], {
      'src/api/handler.ts': [
        "app.get('/users/:id', (req, res) => {",
        "  logger.info('fetching user', { id: req.id });",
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

  it('detects Next.js const-exported route handlers (export const GET = ...)', async () => {
    const context = mockContext(['src/app/api/users/route.ts'], {
      'src/app/api/users/route.ts': [
        'export const GET = async (req) => {',
        "  logger.info('fetching users');",
        '  return Response.json([]);',
        '};',
      ].join('\n'),
    });

    const result = await aspect.run(context);

    expect(
      result.issues.some((issue) =>
        issue.message.includes('logs without a correlation/request ID'),
      ),
    ).toBe(true);
  });

  it('does not flag a handler-registering call and an unrelated module-level log call as the same handler', async () => {
    const context = mockContext(['src/api/health.ts'], {
      'src/api/health.ts': [
        "app.get('/health', () => {",
        "  return 'ok';",
        '});',
        '',
        "logger.info('server started');",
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

    it('flags a newly added handler that logs without a correlation ID', async () => {
      const content = [
        'function helper() {',
        '  return 1;',
        '}',
        '',
        "app.get('/new', (req, res) => {",
        "  logger.info('fetching new resource');",
        '});',
      ].join('\n');

      const diff = [
        'diff --git a/src/routes.ts b/src/routes.ts',
        '--- a/src/routes.ts',
        '+++ b/src/routes.ts',
        '@@ -4,0 +5,3 @@',
        "+app.get('/new', (req, res) => {",
        "+  logger.info('fetching new resource');",
        '+});',
      ].join('\n');

      const context = mockPrContext(['src/routes.ts'], { 'src/routes.ts': content }, diff);
      const result = await aspect.run(context);

      const correlationIssue = result.issues.find((issue) =>
        issue.message.includes('logs without a correlation/request ID'),
      );
      expect(correlationIssue?.line).toBe(6);
    });
  });
});
