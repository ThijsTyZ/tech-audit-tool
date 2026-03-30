import { describe, it, expect } from 'vitest';

import { ConsistencyAspect } from './ConsistencyAspect';
import { type AuditContext } from '../../types';

describe('ConsistencyAspect', () => {
  const aspect = new ConsistencyAspect();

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

  it('should detect inconsistent thresholds in similar functions', async () => {
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': [
        'function getComplexitySeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  if (value > 20) return "high";',
        '  return "low";',
        '}',
      ].join('\n'),
      'src/fileB.ts': [
        'function getSonarSeverity(value: number) {',
        '  if (value > 40) return "critical";',
        '  if (value > 30) return "high";',
        '  return "low";',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues[0]?.message).toContain('Inconsistent thresholds');
  });

  it('should not flag consistent threshold functions', async () => {
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': [
        'function getComplexitySeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  if (value > 20) return "high";',
        '  return "low";',
        '}',
      ].join('\n'),
      'src/fileB.ts': [
        'function getSonarSeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  if (value > 20) return "high";',
        '  return "low";',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag unrelated functions', async () => {
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': [
        'function getComplexitySeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
      'src/fileB.ts': [
        'function calculatePrice(amount: number) {',
        '  if (amount > 100) return "expensive";',
        '  return "cheap";',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should ignore test files', async () => {
    const context = mockContext(['src/fileA.ts', 'src/fileA.test.ts'], {
      'src/fileA.ts': [
        'function getSeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
      'src/fileA.test.ts': [
        'function getSeverity(value: number) {',
        '  if (value > 999) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag functions in the same file', async () => {
    const context = mockContext(['src/fileA.ts'], {
      'src/fileA.ts': [
        'function getComplexitySeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  return "low";',
        '}',
        'function getSonarSeverity(value: number) {',
        '  if (value > 40) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should return clean result for no files', async () => {
    const context = mockContext([], {});

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not treat plain variable assignments as thresholds', async () => {
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': [
        'function getComplexitySeverity(value: number) {',
        '  const limit = 30;',
        '  if (value > limit) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
      'src/fileB.ts': [
        'function getSonarSeverity(value: number) {',
        '  const limit = 50;',
        '  if (value > limit) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
    });

    // Both functions have the same comparison threshold (none extracted from bare `=`),
    // so no inconsistency should be reported.
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag thresholds found only in single-line comments', async () => {
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': [
        'function getComplexitySeverity(value: number) {',
        '  // if (value > 99) return "critical"; // old threshold',
        '  if (value > 30) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
      'src/fileB.ts': [
        'function getSonarSeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag thresholds found only in block comments', async () => {
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': [
        '/*',
        ' * function getOldSeverity(value: number) {',
        ' *   if (value > 99) return "critical";',
        ' * }',
        ' */',
        'function getComplexitySeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
      'src/fileB.ts': [
        'function getSonarSeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not include inline comment values in extracted thresholds', async () => {
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': [
        'function getComplexitySeverity(value: number) {',
        '  if (value > 30) return "critical"; // previously > 99',
        '  return "low";',
        '}',
      ].join('\n'),
      'src/fileB.ts': [
        'function getSonarSeverity(value: number) {',
        '  if (value > 30) return "critical";',
        '  return "low";',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });
});
