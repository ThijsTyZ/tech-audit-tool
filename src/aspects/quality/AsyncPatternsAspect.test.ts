import { describe, expect, it } from 'vitest';

import { AsyncPatternsAspect } from './AsyncPatternsAspect';
import { type AuditContext } from '../../types';

describe('AsyncPatternsAspect', () => {
  const aspect = new AsyncPatternsAspect();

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
      config: {},
    }) as unknown as AuditContext;

  it('should detect await inside a for-loop', async () => {
    const context = mockContext(['src/service.ts'], {
      'src/service.ts': [
        'async function processItems(items: Array<string>) {',
        '  for (const item of items) {',
        '    await fetch(item);',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.length).toBeGreaterThanOrEqual(1);
    expect(
      result.issues.some((issue) => issue.message.includes('await used inside an iteration')),
    ).toBe(true);
  });

  it('should report one await finding per loop, however many awaits it holds', async () => {
    const context = mockContext(['src/service.ts'], {
      'src/service.ts': [
        'async function loadAll(urls: Array<string>) {',
        '  for (const url of urls) {',
        '    const page = await fetch(url);',
        '    bodies.push(await page.text());',
        '  }',
        '  for (const url of urls) {',
        '    await fetch(url);',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const loopIssues = result.issues.filter((issue) =>
      issue.message.includes('await used inside an iteration'),
    );

    expect(loopIssues.map((issue) => issue.line)).toEqual([3, 7]);
  });

  it('should detect await inside a while-loop', async () => {
    const context = mockContext(['src/poll.ts'], {
      'src/poll.ts': [
        'async function poll() {',
        '  while (true) {',
        '    await checkStatus();',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('await used inside an iteration')),
    ).toBe(true);
  });

  it('should detect await inside a forEach callback', async () => {
    const context = mockContext(['src/batch.ts'], {
      'src/batch.ts': [
        'async function batchProcess(items: Array<string>) {',
        '  items.forEach(async (item) => {',
        '    await save(item);',
        '  });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('await used inside an iteration')),
    ).toBe(true);
  });

  it('should NOT flag await outside a loop', async () => {
    const context = mockContext(['src/clean.ts'], {
      'src/clean.ts': [
        'async function fetchData() {',
        '  const result = await fetch("/api/data");',
        '  return result.json();',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.filter((issue) => issue.message.includes('await used inside an iteration')),
    ).toHaveLength(0);
  });

  it('should detect async function without await', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': ['async function getData() {', '  return { name: "test" };', '}'].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('does not use await'))).toBe(true);
  });

  it('should NOT flag async function that uses await', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': [
        'async function loadUser() {',
        '  const user = await fetchUser();',
        '  return user;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.filter((issue) => issue.message.includes('does not use await')),
    ).toHaveLength(0);
  });

  it('should detect mixing .then()/.catch() with async/await', async () => {
    const context = mockContext(['src/mixed.ts'], {
      'src/mixed.ts': [
        'async function loadData() {',
        '  const result = await fetchData();',
        '  return result.json().then((data) => data.items);',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Mixing .then()/.catch()'))).toBe(
      true,
    );
  });

  it('should NOT flag .then() in a non-async function', async () => {
    const context = mockContext(['src/promise.ts'], {
      'src/promise.ts': [
        'function loadData() {',
        '  return fetchData().then((data) => data.items);',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.filter((issue) => issue.message.includes('Mixing .then()/.catch()')),
    ).toHaveLength(0);
  });

  it('should detect Promise constructor with async executor', async () => {
    const context = mockContext(['src/wrap.ts'], {
      'src/wrap.ts': [
        'function doWork() {',
        '  return new Promise(async (resolve) => {',
        '    const data = await fetchData();',
        '    resolve(data);',
        '  });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) =>
        issue.message.includes('Promise constructor with async executor'),
      ),
    ).toBe(true);
  });

  it('should NOT flag regular Promise constructor', async () => {
    const context = mockContext(['src/normal.ts'], {
      'src/normal.ts': [
        'function doWork() {',
        '  return new Promise((resolve) => {',
        '    setTimeout(() => resolve(42), 100);',
        '  });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.filter((issue) =>
        issue.message.includes('Promise constructor with async executor'),
      ),
    ).toHaveLength(0);
  });

  it('should return score 100 for clean async code', async () => {
    const context = mockContext(['src/clean.ts'], {
      'src/clean.ts': [
        'async function fetchUsers() {',
        '  const response = await fetch("/api/users");',
        '  return response.json();',
        '}',
        '',
        'async function processAll(urls: Array<string>) {',
        '  const results = await Promise.all(urls.map((url) => fetch(url)));',
        '  return results;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should handle empty files gracefully', async () => {
    const context = mockContext(['src/empty.ts'], {
      'src/empty.ts': '',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should skip comment lines', async () => {
    const context = mockContext(['src/comments.ts'], {
      'src/comments.ts': ['// async function unused() {', '//   return 42;', '// }'].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should skip block comments', async () => {
    const context = mockContext(['src/block.ts'], {
      'src/block.ts': ['/*', 'async function old() {', '  return 42;', '}', '*/'].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect multiple issues in one file', async () => {
    const context = mockContext(['src/bad.ts'], {
      'src/bad.ts': [
        'async function noAwait() {',
        '  return 42;',
        '}',
        '',
        'function wrap() {',
        '  return new Promise(async (resolve) => {',
        '    resolve(42);',
        '  });',
        '}',
        '',
        'async function loopAwait(items: Array<string>) {',
        '  for (const item of items) {',
        '    await process(item);',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues.length).toBeGreaterThanOrEqual(3);
  });

  it('should NOT flag .map() inside Promise.all() on same line', async () => {
    const context = mockContext(['src/parallel.ts'], {
      'src/parallel.ts': [
        'async function processAll(items: Array<string>) {',
        '  const results = await Promise.all(items.map(async (item) => fetchData(item)));',
        '  return results;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.filter((issue) => issue.message.includes('await used inside an iteration')),
    ).toHaveLength(0);
  });

  it('should NOT flag .map() inside multiline Promise.all()', async () => {
    const context = mockContext(['src/multi.ts'], {
      'src/multi.ts': [
        'async function processAll(items: Array<string>) {',
        '  const results = await Promise.all(',
        '    items.map(async (item) => {',
        '      return await fetchData(item);',
        '    }),',
        '  );',
        '  return results;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.filter((issue) => issue.message.includes('await used inside an iteration')),
    ).toHaveLength(0);
  });

  it('should NOT flag .map() inside Promise.allSettled()', async () => {
    const context = mockContext(['src/settled.ts'], {
      'src/settled.ts': [
        'async function tryAll(items: Array<string>) {',
        '  const results = await Promise.allSettled(items.map(async (item) => fetch(item)));',
        '  return results;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.filter((issue) => issue.message.includes('await used inside an iteration')),
    ).toHaveLength(0);
  });

  it('should still flag .forEach() without Promise.all', async () => {
    const context = mockContext(['src/bad-foreach.ts'], {
      'src/bad-foreach.ts': [
        'async function process(items: Array<string>) {',
        '  items.forEach(async (item) => {',
        '    await save(item);',
        '  });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('await used inside an iteration')),
    ).toBe(true);
  });

  it('should NOT flag patterns inside string literals', async () => {
    const context = mockContext(['src/strings.ts'], {
      'src/strings.ts': [
        'function getDescription() {',
        '  const msg = "await is a keyword used for async operations";',
        "  const tip = 'use .then() or .catch() for promise handling';",
        '  return msg + tip;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should NOT flag patterns inside template literals', async () => {
    const context = mockContext(['src/template.ts'], {
      'src/template.ts': [
        'function getHelp() {',
        '  const guide = `You should await the result`;',
        '  return guide;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should still flag real patterns on lines that also have strings', async () => {
    const context = mockContext(['src/mixed-string.ts'], {
      'src/mixed-string.ts': [
        'async function process(items: Array<string>) {',
        '  for (const item of items) {',
        '    const result = await fetch("https://api.example.com");',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('await used inside an iteration')),
    ).toBe(true);
  });

  it('should detect one-line forEach callback with await', async () => {
    const context = mockContext(['src/oneliner.ts'], {
      'src/oneliner.ts': [
        'async function process(items: Array<string>) {',
        '  items.forEach(async (x) => await save(x));',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('await used inside an iteration')),
    ).toBe(true);
  });

  it('should NOT flag patterns inside inline block comments', async () => {
    const context = mockContext(['src/inline-comment.ts'], {
      'src/inline-comment.ts': [
        'async function doWork() {',
        '  const result = fetchData(); /* await is not used here */',
        '  return result;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should have correct id and name', () => {
    expect(aspect.id).toBe('async-patterns');
    expect(aspect.name).toBe('Async/Await Anti-Patterns');
  });
});
