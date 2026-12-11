import { describe, it, expect } from 'vitest';

import { TypeScriptCastingAspect } from './TypeScriptCastingAspect';
import { type AuditContext } from '../../types';

describe('TypeScriptCastingAspect', () => {
  const aspect = new TypeScriptCastingAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
    }) as unknown as AuditContext;

  it('should detect "as unknown as" casting (critical)', async () => {
    // Note: aspect excludes files with .test that contain 'test' in name or path potentially?
    // It filters !file.includes('.test.')
    const context = mockContext(['src/unknown.ts'], {
      'src/unknown.ts': 'const x = y as unknown as string;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('Force casting detected'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('high');
  });

  it('should detect "as any" casting (critical/high)', async () => {
    const context = mockContext(['src/any-cast.ts'], {
      'src/any-cast.ts': 'const x = y as any;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('Casting to any detected'));
    expect(issue).toBeDefined();
  });

  it('should detect standard casting (low)', async () => {
    const context = mockContext(['src/cast.ts'], {
      'src/cast.ts': 'const x = y as string;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) =>
      index.message.startsWith('Type assertion detected'),
    );
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('low');
  });

  // Keep test file ignore check
  it('should ignore test files', async () => {
    const context = mockContext(['src/foo.test.ts'], {
      'src/foo.test.ts': 'const x = y as any;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('records cast and non-null assertion counts as metrics without scoring non-null assertions', async () => {
    const context = mockContext(['src/metrics.ts'], {
      'src/metrics.ts': [
        'const a = b as unknown as C;',
        'const d = e as any;',
        'const f = g as Widget;',
        'const name = user!.profile!.name;',
      ].join('\n'),
    });

    const result = await aspect.run(context);

    expect(result.metrics).toEqual({
      forceCasts: 1,
      anyCasts: 1,
      regularCasts: 1,
      nonNullAssertions: 2,
    });
    expect(result.issues).toHaveLength(3);
    expect(result.details).toContain('Non-null assertions (not scored): 2');
  });
});
