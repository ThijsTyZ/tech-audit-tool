import { describe, it, expect } from 'vitest';

import { AiCodePatternsAspect } from './AiCodePatternsAspect';
import { type AuditContext } from '../../types';

describe('AiCodePatternsAspect', () => {
  const aspect = new AiCodePatternsAspect();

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

  it('should return score 100 for clean project', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { express: '4.18.0' } }),
      'src/app.ts': "import express from 'express';\nconst app = express();",
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect hallucinated imports', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { express: '4.18.0' } }),
      'src/app.ts': "import { magic } from 'nonexistent-package';",
    });
    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.message.includes('uninstalled package'))).toBe(true);
  });

  it('should not flag installed packages', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { lodash: '4.17.0' } }),
      'src/app.ts': "import { get } from 'lodash';",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('uninstalled package'))).toBe(
      false,
    );
  });

  it('should not flag Node.js built-in modules', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: {} }),
      'src/app.ts': "import path from 'path';\nimport fs from 'node:fs';",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('uninstalled package'))).toBe(
      false,
    );
  });

  it('should detect placeholder throw statements', async () => {
    const context = mockContext(['src/service.ts'], {
      'package.json': JSON.stringify({ dependencies: {} }),
      'src/service.ts': "throw new Error('not implemented');",
    });
    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('Placeholder implementation')),
    ).toBe(true);
  });

  it('should detect fake auth functions', async () => {
    const context = mockContext(['src/auth.ts'], {
      'package.json': JSON.stringify({ dependencies: {} }),
      'src/auth.ts': 'const isAuthenticated = () => true;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('always returns true'))).toBe(true);
    expect(
      result.issues.find((issue) => issue.message.includes('always returns true'))?.severity,
    ).toBe('critical');
  });

  it('should not flag import-like text inside string literals', async () => {
    const context = mockContext(['src/rules.ts'], {
      'package.json': JSON.stringify({ dependencies: {} }),
      'src/rules.ts': [
        'const rule = {',
        '  message: \'Use named imports instead: import { useState } from "react"\',',
        '};',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('uninstalled package'))).toBe(
      false,
    );
  });

  it('should detect low test-to-source ratio', async () => {
    const sourceFiles = Array.from({ length: 25 }, (_, index) => `src/file${index.toString()}.ts`);
    const testFile = 'src/file0.test.ts';
    const fileContentMap: Record<string, string> = {
      'package.json': JSON.stringify({ dependencies: {} }),
    };
    for (const file of sourceFiles) {
      fileContentMap[file] = 'export const x = 1;';
    }
    fileContentMap[testFile] = "it('works', () => {});";

    const context = mockContext([...sourceFiles, testFile], fileContentMap);
    const result = await aspect.run(context);
    const ratioIssue = result.issues.find((issue) =>
      issue.message.includes('test-to-source ratio'),
    );
    expect(ratioIssue).toBeDefined();
    expect(ratioIssue?.details).toContain('Source files without a matching test file');
    expect(ratioIssue?.details).toContain('src/file1.ts');
    // file0.ts has a matching test file and should not be listed as untested
    expect(ratioIssue?.details).not.toContain('`src/file0.ts`');
  });
});
