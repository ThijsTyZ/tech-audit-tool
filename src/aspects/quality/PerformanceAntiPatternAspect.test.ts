import { describe, it, expect } from 'vitest';

import { PerformanceAntiPatternAspect } from './PerformanceAntiPatternAspect';
import { type AuditContext } from '../../types';

describe('PerformanceAntiPatternAspect', () => {
  const aspect = new PerformanceAntiPatternAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPrMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('should detect new RegExp() inside a for-loop', async () => {
    const context = mockContext(['src/parser.ts'], {
      'src/parser.ts': [
        'function search(items, pattern) {',
        '  for (const item of items) {',
        '    const regex = new RegExp(pattern);',
        '    if (regex.test(item)) return item;',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('new RegExp()');
  });

  it('should not flag new RegExp() at module level', async () => {
    const context = mockContext(['src/parser.ts'], {
      'src/parser.ts': [
        'const regex = new RegExp(pattern);',
        'function search(items) {',
        '  for (const item of items) {',
        '    if (regex.test(item)) return item;',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect JSON.parse(JSON.stringify()) for deep cloning', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': 'const clone = JSON.parse(JSON.stringify(obj));',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('JSON.parse(JSON.stringify())');
    expect(result.issues[0]?.recommendation).toContain('structuredClone');
  });

  it('should detect new RegExp() inside .forEach callback', async () => {
    const context = mockContext(['src/search.ts'], {
      'src/search.ts': [
        'function search(items, pattern) {',
        '  items.forEach((item) => {',
        '    const regex = new RegExp(pattern);',
        '    console.log(regex.test(item));',
        '  });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('new RegExp()');
  });

  it('should detect string concatenation in loops', async () => {
    const context = mockContext(['src/builder.ts'], {
      'src/builder.ts': [
        'function buildHtml(items) {',
        '  let html = "";',
        '  for (const item of items) {',
        // eslint-disable-next-line no-template-curly-in-string
        '    html += `<li>${item}</li>`;',
        '  }',
        '  return html;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('+=');
  });

  it('should not flag numeric += in loops', async () => {
    const context = mockContext(['src/math.ts'], {
      'src/math.ts': [
        'function sum(items) {',
        '  let total = 0;',
        '  for (const item of items) {',
        '    total += 1;',
        '  }',
        '  return total;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should return score 100 for clean code', async () => {
    const context = mockContext(['src/clean.ts'], {
      'src/clean.ts': [
        'const regex = /pattern/;',
        'const clone = structuredClone(obj);',
        'const result = items.map((item) => item.name).join(", ");',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect new RegExp() inside while loop', async () => {
    const context = mockContext(['src/reader.ts'], {
      'src/reader.ts': [
        'function read(lines, pattern) {',
        '  let index = 0;',
        '  while (index < lines.length) {',
        '    const regex = new RegExp(pattern);',
        '    index++;',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('new RegExp()');
  });
});
