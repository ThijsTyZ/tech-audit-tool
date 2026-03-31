import { describe, it, expect } from 'vitest';

import { TestAdequacyAspect } from './TestAdequacyAspect';
import { type AuditContext } from '../../types';

describe('TestAdequacyAspect', () => {
  const aspect = new TestAdequacyAspect();

  const mockPrContext = (
    changedFiles: Array<string>,
    diffMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files: [],
      isPullRequestMode: true,
      getChangedFiles: async () => changedFiles,
      getDiff: async (file: string) => diffMap[file] ?? '',
      readFile: async () => '',
      fileExists: async () => false,
    }) as unknown as AuditContext;

  it('should skip in non-PR mode', async () => {
    const context = {
      projectRoot: '/test',
      files: [],
      isPullRequestMode: false,
      getChangedFiles: async () => [],
      getDiff: async () => '',
      readFile: async () => '',
      fileExists: async () => false,
    } as unknown as AuditContext;

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('only applicable in PR mode');
  });

  it('should detect untested new functions', async () => {
    const context = mockPrContext(['src/utils.ts'], {
      'src/utils.ts': [
        '+export function calculateScore(items) {',
        '+  return items.reduce((sum, item) => sum + item.score, 0);',
        '+}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('calculateScore');
  });

  it('should detect untested new classes', async () => {
    const context = mockPrContext(['src/MyService.ts'], {
      'src/MyService.ts': '+export class MyService {',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('MyService');
  });

  it('should detect untested arrow functions', async () => {
    const context = mockPrContext(['src/helpers.ts'], {
      'src/helpers.ts': '+const formatDate = (date) => {',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('formatDate');
  });

  it('should pass when test file references the new function', async () => {
    const context = mockPrContext(['src/utils.ts', 'src/utils.test.ts'], {
      'src/utils.ts': '+export function calculateScore(items) {',
      'src/utils.test.ts': "+it('should calculate score', () => { calculateScore([]); });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should flag functions not referenced in the test file', async () => {
    const context = mockPrContext(['src/utils.ts', 'src/utils.test.ts'], {
      'src/utils.ts': [
        '+export function calculateScore(items) {',
        '+export function formatResult(result) {',
      ].join('\n'),
      'src/utils.test.ts': "+it('should calculate', () => { calculateScore([]); });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(50);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('formatResult');
  });

  it('should detect multi-line arrow functions', async () => {
    const context = mockPrContext(['src/utils.ts'], {
      'src/utils.ts': [
        '+const processItems = (',
        '+  items: ReadonlyArray<Item>,',
        '+  options: Options,',
        '+) => {',
        '+  return items.filter(Boolean);',
        '+};',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('processItems');
  });

  it('should not count chained method calls as arrow function declarations', async () => {
    const context = mockPrContext(['src/parser.ts'], {
      'src/parser.ts': ['+const items = entries.map((', '+  x', '+) => x.name);'].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not count non-arrow assignments as declarations', async () => {
    const context = mockPrContext(['src/parser.ts'], {
      'src/parser.ts': [
        '+const names = entries.map((entry) => entry.name);',
        '+const definitions = Object.keys(config);',
        '+const to = path.resolve(destination);',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('No new function or class declarations');
  });

  it('should match test files co-located in the same directory', async () => {
    const context = mockPrContext(['/test/src/utils.ts', '/test/src/utils.test.ts'], {
      '/test/src/utils.ts': '+export function calculate() {',
      '/test/src/utils.test.ts': "+it('should calculate', () => { calculate(); });",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should return clean result when no declarations are added', async () => {
    const context = mockPrContext(['src/utils.ts'], {
      'src/utils.ts': "+const x = 1;\n+console.log('hello');",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('No new function or class declarations');
  });

  it('should ignore test files as source files', async () => {
    const context = mockPrContext(['src/utils.test.ts'], {
      'src/utils.test.ts': '+function helperForTest() {',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should note when no test files are in the PR', async () => {
    const context = mockPrContext(['src/utils.ts'], {
      'src/utils.ts': '+export function newFeature() {',
    });

    const result = await aspect.run(context);
    expect(result.summary).toContain('No test files were modified');
  });
});
