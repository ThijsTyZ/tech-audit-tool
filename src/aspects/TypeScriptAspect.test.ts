import { describe, it, expect } from 'vitest';

import { TypeScriptAspect } from './TypeScriptAspect';
import { type AuditContext } from '../types';

describe('TypeScriptAspect', () => {
  const aspect = new TypeScriptAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    commandOutputMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: async (path: string) => Promise.resolve(Boolean(fileContentMap[path])),
      execCommand: async (cmd: string) => Promise.resolve(commandOutputMap[cmd] ?? ''),
    }) as unknown as AuditContext;

  it('should return 0 score if tsconfig.json is missing', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toContain('tsconfig.json not found');
  });

  it('should return 100 score if strict is true and all extra flags are enabled', async () => {
    const tsconfig = {
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        noImplicitReturns: true,
        noFallthroughCasesInSwitch: true,
        forceConsistentCasingInFileNames: true,
        skipLibCheck: true,
      },
    };
    const context = mockContext(['tsconfig.json'], {
      'tsconfig.json': JSON.stringify(tsconfig),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should deduct points for missing strict mode', async () => {
    const tsconfig = {
      compilerOptions: {
        // strict is missing (defaults to false)
      },
    };
    const context = mockContext(['tsconfig.json'], {
      'tsconfig.json': JSON.stringify(tsconfig),
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const strictIssue = result.issues.find(
      (index) => index.message === 'Strict mode is not explicitly enabled',
    );
    expect(strictIssue).toBeDefined();
    expect(strictIssue?.details).toContain('recommended as a baseline');
  });

  it('should deduct points for missing individual strict flags', async () => {
    const tsconfig = {
      compilerOptions: {
        strict: false, // Explicitly false to test individual flags
        noImplicitAny: false,
      },
    };
    const context = mockContext(['tsconfig.json'], {
      'tsconfig.json': JSON.stringify(tsconfig),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((index) => index.message === 'noImplicitAny is disabled');
    expect(issue).toBeDefined();
    expect(issue?.details).toContain('Prevents the compiler from defaulting to "any"');
  });

  it('should deduct points for missing extra quality flags', async () => {
    const tsconfig = {
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: false,
      },
    };
    const context = mockContext(['tsconfig.json'], {
      'tsconfig.json': JSON.stringify(tsconfig),
    });

    const result = await aspect.run(context);
    const issue = result.issues.find(
      (index) => index.message === 'noUncheckedIndexedAccess is not enabled',
    );
    expect(issue).toBeDefined();
    expect(issue?.details).toContain('Adds "undefined" to the type of any indexed access');
  });

  it('should deduct points for compilation errors', async () => {
    const tsconfig = {
      compilerOptions: {
        strict: true,
        noUncheckedIndexedAccess: true,
        noImplicitReturns: true,
        noFallthroughCasesInSwitch: true,
        forceConsistentCasingInFileNames: true,
        skipLibCheck: true,
      },
    };
    const context = mockContext(
      ['tsconfig.json'],
      { 'tsconfig.json': JSON.stringify(tsconfig) },
      {
        'tsc --noEmit':
          'src/main.ts(1,1): error TS2322: Type "string" is not assignable to type "number".',
      },
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find(
      (index) => index.message === 'TypeScript compilation errors found',
    );
    expect(issue).toBeDefined();
    expect(issue?.details).toContain('error TS2322');
  });
});
