import { describe, it, expect } from 'vitest';

import { TypeScriptAspect } from './TypeScriptAspect';
import {
  createFakeAuditContext,
  exited,
  failedToRun,
  type FakeCommandOutcome,
} from '../../testUtils/fakeAuditContext';
import { type AuditContext } from '../../types';

describe('TypeScriptAspect', () => {
  const aspect = new TypeScriptAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    commands: Record<string, FakeCommandOutcome> = {},
  ): AuditContext => createFakeAuditContext({ files, fileContents: fileContentMap, commands });

  it('should return 0 score if tsconfig.json is missing', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('Missing tsconfig.json');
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
    expect(strictIssue?.filePath).toBe('tsconfig.json');
  });

  it('should point flag issues at the line in tsconfig.json where the flag is declared', async () => {
    const tsconfigContent = `{
  "compilerOptions": {
    "strict": false,
    "noImplicitAny": false
  }
}`;
    const context = mockContext(['tsconfig.json'], {
      'tsconfig.json': tsconfigContent,
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((index) => index.message === 'noImplicitAny is disabled');
    expect(issue?.filePath).toBe('tsconfig.json');
    expect(issue?.line).toBe(4);
  });

  it('should fall back to the compilerOptions line for flags missing from tsconfig.json', async () => {
    const tsconfigContent = `{
  "compilerOptions": {
    "strict": false
  }
}`;
    const context = mockContext(['tsconfig.json'], {
      'tsconfig.json': tsconfigContent,
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((index) => index.message === 'noImplicitAny is disabled');
    expect(issue?.filePath).toBe('tsconfig.json');
    expect(issue?.line).toBe(2);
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
    expect(issue?.details).toContain('Prevents defaulting to "any".');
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
      (index) => index.message === 'noUncheckedIndexedAccess is disabled',
    );
    expect(issue).toBeDefined();
    expect(issue?.details).toContain('Adds undefined to indexed access.');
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
        // tsc exits with 2 when it finds errors.
        'npx tsc --noEmit': exited(
          2,
          'src/main.ts(1,1): error TS2322: Type "string" is not assignable to type "number".',
        ),
      },
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message === 'TypeScript compilation errors');
    expect(issue).toBeDefined();
    expect(issue?.details).toContain('error TS2322');
  });

  it('should report a compiler that cannot start instead of assuming no errors', async () => {
    const context = mockContext(
      ['tsconfig.json'],
      { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }) },
      { 'npx tsc --noEmit': failedToRun('spawn npx ENOENT') },
    );

    const result = await aspect.run(context);
    const issue = result.issues.find(
      (index) => index.message === 'Could not run the TypeScript compiler',
    );
    expect(issue?.details).toBe('spawn npx ENOENT');
  });

  it('should report a non-zero exit without compiler diagnostics as an execution problem', async () => {
    const context = mockContext(
      ['tsconfig.json'],
      { 'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }) },
      { 'npx tsc --noEmit': exited(1, '', 'npm error could not determine executable to run') },
    );

    const result = await aspect.run(context);
    const issue = result.issues.find(
      (index) => index.message === 'Could not run the TypeScript compiler',
    );
    expect(issue).toMatchObject({
      details: 'npm error could not determine executable to run',
      isExecutionFailure: true,
    });
    expect(result.issues.some((index) => index.message === 'TypeScript compilation errors')).toBe(
      false,
    );
  });
});
