import { describe, expect, it } from 'vitest';

import { ErrorHandlingAspect } from './ErrorHandlingAspect';
import { type AuditContext } from '../../types';

describe('ErrorHandlingAspect', () => {
  const aspect = new ErrorHandlingAspect();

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

  it('should detect an empty catch block', async () => {
    const context = mockContext(['src/service.ts'], {
      'src/service.ts': [
        'async function fetchData() {',
        '  try {',
        '    return await fetch("/api");',
        '  } catch (error) {',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((item) => item.message.includes('Empty catch block'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('high');
  });

  it('should detect an empty catch block with only a comment inside', async () => {
    const context = mockContext(['src/service.ts'], {
      'src/service.ts': [
        'try {',
        '  doSomething();',
        '} catch (error) {',
        '  // intentionally empty',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('Empty catch block'));
    expect(issue).toBeDefined();
  });

  it('should not flag a catch block that re-throws', async () => {
    const context = mockContext(['src/service.ts'], {
      'src/service.ts': [
        'try {',
        '  doSomething();',
        '} catch (error) {',
        '  throw new Error("wrapped", { cause: error });',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const emptyCatchIssue = result.issues.find((item) =>
      item.message.includes('Empty catch block'),
    );
    const logOnlyIssue = result.issues.find((item) => item.message.includes('only logs'));
    expect(emptyCatchIssue).toBeUndefined();
    expect(logOnlyIssue).toBeUndefined();
  });

  it('should detect a catch block that only calls console.error', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': [
        'try {',
        '  await save();',
        '} catch (error) {',
        '  console.error("save failed", error);',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('only logs'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('medium');
  });

  it('should detect a catch block that only calls console.log', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': [
        'function loadConfig() {',
        '  try {',
        '    return JSON.parse(data);',
        '  } catch (error) {',
        '    console.log("parse error", error);',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('only logs'));
    expect(issue).toBeDefined();
  });

  it('should not flag a catch block that logs AND re-throws', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': [
        'try {',
        '  await save();',
        '} catch (error) {',
        '  console.error("save failed", error);',
        '  throw error;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const logOnlyIssue = result.issues.find((item) => item.message.includes('only logs'));
    expect(logOnlyIssue).toBeUndefined();
  });

  it('should not flag a catch block that logs and returns a fallback', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': [
        'function parse(data: string) {',
        '  try {',
        '    return JSON.parse(data);',
        '  } catch (error) {',
        '    console.warn("parse failed", error);',
        '    return null;',
        '  }',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const logOnlyIssue = result.issues.find((item) => item.message.includes('only logs'));
    expect(logOnlyIssue).toBeUndefined();
  });

  it('should detect catch (e: any)', async () => {
    const context = mockContext(['src/handler.ts'], {
      'src/handler.ts': [
        'try {',
        '  process();',
        '} catch (e: any) {',
        '  console.error(e.message);',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('Untyped catch parameter'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('medium');
    expect(issue?.recommendation).toContain('unknown');
  });

  it('should not flag catch (error: unknown)', async () => {
    const context = mockContext(['src/handler.ts'], {
      'src/handler.ts': [
        'try {',
        '  process();',
        '} catch (error: unknown) {',
        '  if (error instanceof Error) console.error(error.message);',
        '  throw error;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('Untyped catch parameter'));
    expect(issue).toBeUndefined();
  });

  it('should detect .then() without a .catch() handler', async () => {
    const context = mockContext(['src/loader.ts'], {
      'src/loader.ts': ['fetch("/api/data").then((response) => response.json());'].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('.then()'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('medium');
  });

  it('should not flag .then() when .catch() is chained on the same line', async () => {
    const context = mockContext(['src/loader.ts'], {
      'src/loader.ts': [
        'fetch("/api/data").then((response) => response.json()).catch((error) => console.error(error));',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('.then()'));
    expect(issue).toBeUndefined();
  });

  it('should not flag .then() when .catch() follows on nearby lines', async () => {
    const context = mockContext(['src/loader.ts'], {
      'src/loader.ts': [
        'fetch("/api/data")',
        '  .then((response) => response.json())',
        '  .catch((error) => console.error(error));',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('.then()'));
    expect(issue).toBeUndefined();
  });

  it('should not flag .then() with a rejection handler as its second argument', async () => {
    const context = mockContext(['src/products.ts'], {
      'src/products.ts': [
        'fetchProducts(url).then(setProducts, () => setProducts([]));',
        'load().then(',
        '  (value) => use(value, { retries: 2 }),',
        '  (error) => report(error),',
        ');',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it('should flag .then() whose only argument has a comma inside it', async () => {
    const context = mockContext(['src/products.ts'], {
      'src/products.ts': "fetchProducts(url).then((items) => render(items, 'grid'));",
    });

    const result = await aspect.run(context);
    expect(result.issues.map((issue) => issue.line)).toEqual([1]);
  });

  it('should detect a fire-and-forget async callback with await but no try/catch', async () => {
    const context = mockContext(['src/widget.ts'], {
      'src/widget.ts': [
        "button.addEventListener('click', async () => {",
        '  const user = await fetchUser(id);',
        '  render(user);',
        '});',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('Async callback uses await'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('low');
    expect(issue?.line).toBe(1);
  });

  it('should not flag a fire-and-forget async callback with await inside try/catch', async () => {
    const context = mockContext(['src/widget.ts'], {
      'src/widget.ts': [
        'setTimeout(async () => {',
        '  try {',
        '    await refresh();',
        '  } catch (error) {',
        '    reportError(error);',
        '  }',
        '}, 1000);',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('Async callback uses await'));
    expect(issue).toBeUndefined();
  });

  it('should not flag a named async function that lets errors propagate to its caller', async () => {
    const context = mockContext(['src/fetcher.ts'], {
      'src/fetcher.ts': [
        'async function loadUser(id: string) {',
        '  const user = await fetchUser(id);',
        '  return user;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toEqual([]);
  });

  it.each([
    ['with a binding', '  } catch (error) {}'],
    ['without a binding', '  } catch {}'],
  ])('should detect an empty catch block on one line %s', async (_label, catchLine) => {
    const context = mockContext(['src/storage.ts'], {
      'src/storage.ts': [
        'export function readSetting(raw: string): unknown {',
        '  try {',
        '    return JSON.parse(raw);',
        catchLine,
        '  return undefined;',
        '}',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((item) => item.message.includes('Empty catch block'));
    expect(issue?.line).toBe(4);
  });

  it('should detect a log-only catch block on one line', async () => {
    const context = mockContext(['src/storage.ts'], {
      'src/storage.ts': ['try {', '  save();', '} catch (error) { console.error(error); }'].join(
        '\n',
      ),
    });

    const result = await aspect.run(context);
    expect(result.issues.map((issue) => issue.message)).toEqual([
      'Catch block only logs the error without re-throwing or recovering.',
    ]);
  });

  it('should return score 100 for clean code with no issues', async () => {
    const context = mockContext(['src/clean.ts'], {
      'src/clean.ts': ['function add(a: number, b: number): number {', '  return a + b;', '}'].join(
        '\n',
      ),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should return score below 100 when issues are found', async () => {
    const context = mockContext(['src/bad.ts'], {
      'src/bad.ts': ['try {', '  doSomething();', '} catch (error) {', '}'].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('should include correct aspect metadata in result', async () => {
    const context = mockContext(['src/sample.ts'], {
      'src/sample.ts': ['try {', '  run();', '} catch (e: any) {', '}'].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.summary).toContain('issue');
    expect(result.details).toContain('Scanned');
    expect(result.aspectId).toBe('error-handling');
    expect(result.aspectName).toBe('Error Handling Patterns');
  });
});
