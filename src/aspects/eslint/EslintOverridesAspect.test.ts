import { describe, it, expect } from 'vitest';

import { EslintOverridesAspect } from './EslintOverridesAspect';
import { type AuditContext } from '../../types';

describe('EslintOverridesAspect', () => {
  const aspect = new EslintOverridesAspect();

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

  it('should detect eslint-disable (critical)', async () => {
    const context = mockContext(['src/file.ts'], {
      'src/file.ts': '/* eslint-disable */',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('eslint-disable (all)'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('critical');
  });

  it('should detect eslint-disable-line (high)', async () => {
    const context = mockContext(['src/line.ts'], {
      'src/line.ts': 'const x = any; // eslint-disable-line',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('eslint-disable-line'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('high');
  });

  it('should detect eslint-disable-next-line (medium)', async () => {
    const context = mockContext(['src/next.ts'], {
      'src/next.ts': '// eslint-disable-next-line\nconst x = any;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('eslint-disable-next-line'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('medium');
  });

  it('should ignore test files', async () => {
    const context = mockContext(['src/test.spec.ts'], {
      'src/test.spec.ts': '/* eslint-disable */',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should name the disabled rules, without the justification', async () => {
    const context = mockContext(['src/rules.ts'], {
      'src/rules.ts': [
        'const x: any = 1; // eslint-disable-line @typescript-eslint/no-explicit-any',
        '// eslint-disable-next-line no-console, no-alert -- CLI output',
        'console.log(x);',
      ].join('\n'),
    });

    const result = await aspect.run(context);

    expect(result.issues.map((issue) => issue.message)).toEqual([
      'ESLint override detected: eslint-disable-line (@typescript-eslint/no-explicit-any)',
      'ESLint override detected: eslint-disable-next-line (no-console, no-alert)',
    ]);
  });

  it('should downgrade severity and penalty for justified eslint-disable-next-line overrides', async () => {
    const context = mockContext(['src/justified.ts'], {
      'src/justified.ts':
        '// eslint-disable-next-line no-explicit-any -- legacy type, safe to ignore',
    });

    const result = await aspect.run(context);

    const issue = result.issues.find((item) => item.message.includes('eslint-disable-next-line'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('low');
    // Normal penalty for eslint-disable-next-line is 2; with justification it should be 1
    expect(result.score).toBe(99);
  });

  it('should NOT downgrade eslint-disable (all) even when a justification is present', async () => {
    const context = mockContext(['src/all-disabled.ts'], {
      'src/all-disabled.ts': '/* eslint-disable */ -- legacy file, covered by separate review',
    });

    const result = await aspect.run(context);

    const issue = result.issues.find((item) => item.message.includes('eslint-disable (all)'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('critical');
    // Normal penalty for eslint-disable (all) is 10; must not be reduced
    expect(result.score).toBe(90);
  });
});
