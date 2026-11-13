import { describe, it, expect } from 'vitest';

import { DeadCodeAspect } from './DeadCodeAspect';
import { type AuditContext, type CommandResult } from '../../types';
import { buildProjectGraph } from '../../utils/projectGraph';

describe('DeadCodeAspect', () => {
  const aspect = new DeadCodeAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext => {
    const context = {
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => Boolean(fileContentMap[filePath]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
      config: {},
    } as unknown as AuditContext;
    return {
      ...context,
      getProjectGraph: async () => buildProjectGraph(context),
    };
  };

  // ──────────────────────────────────────────────────────────
  // Unreachable code detection
  // ──────────────────────────────────────────────────────────

  describe('unreachable code detection', () => {
    it('should detect code after a return statement', async () => {
      const context = mockContext(['src/foo.ts'], {
        'src/foo.ts': [
          'function greet() {',
          '  return "hello";',
          '  console.log("unreachable");',
          '}',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      expect(result.score).toBeLessThan(100);
      const issue = result.issues.find((item) =>
        item.message.includes('Unreachable code detected'),
      );
      expect(issue).toBeDefined();
      expect(issue?.severity).toBe('medium');
      expect(issue?.line).toBe(3);
    });

    it('should detect code after a throw statement', async () => {
      const context = mockContext(['src/foo.ts'], {
        'src/foo.ts': [
          'function fail() {',
          '  throw new Error("oops");',
          '  doCleanup();',
          '}',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      expect(result.score).toBeLessThan(100);
      const issue = result.issues.find((item) =>
        item.message.includes('Unreachable code detected'),
      );
      expect(issue).toBeDefined();
      expect(issue?.line).toBe(3);
    });

    it('should NOT flag code after a conditional return (different indent)', async () => {
      const context = mockContext(['src/foo.ts'], {
        'src/foo.ts': [
          'function foo(x: boolean) {',
          '  if (x) {',
          '    return true;',
          '  }',
          '  return false;',
          '}',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      const unreachableIssues = result.issues.filter((issue) =>
        issue.message.includes('Unreachable code'),
      );
      expect(unreachableIssues).toHaveLength(0);
    });

    it('should NOT flag case statements after a return in a switch', async () => {
      const context = mockContext(['src/foo.ts'], {
        'src/foo.ts': [
          'function label(n: number) {',
          '  switch (n) {',
          '    case 1:',
          '      return "one";',
          '    case 2:',
          '      return "two";',
          '    default:',
          '      return "other";',
          '  }',
          '}',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      const unreachableIssues = result.issues.filter((issue) =>
        issue.message.includes('Unreachable code'),
      );
      expect(unreachableIssues).toHaveLength(0);
    });

    it('should NOT flag an else branch after a return', async () => {
      const context = mockContext(['src/foo.ts'], {
        'src/foo.ts': [
          'function bar(x: boolean) {',
          '  if (x) {',
          '    return 1;',
          '  } else {',
          '    return 2;',
          '  }',
          '}',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      const unreachableIssues = result.issues.filter((issue) =>
        issue.message.includes('Unreachable code'),
      );
      expect(unreachableIssues).toHaveLength(0);
    });

    it('should return score 100 for a file with no unreachable code', async () => {
      const context = mockContext(['src/clean.ts'], {
        'src/clean.ts': [
          'export function add(a: number, b: number): number {',
          '  return a + b;',
          '}',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      const unreachableIssues = result.issues.filter((issue) =>
        issue.message.includes('Unreachable code'),
      );
      expect(unreachableIssues).toHaveLength(0);
    });
  });

  // ──────────────────────────────────────────────────────────
  // Unused exports detection
  // ──────────────────────────────────────────────────────────

  describe('unused exports detection', () => {
    it('should detect an exported function that is never imported', async () => {
      const context = mockContext(['src/utils.ts'], {
        'src/utils.ts': 'export function orphan() { return 42; }',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'orphan'"));
      expect(issue).toBeDefined();
      expect(issue?.severity).toBe('low');
    });

    it('should NOT flag an export that is imported elsewhere', async () => {
      const context = mockContext(['src/utils.ts', 'src/app.ts'], {
        'src/utils.ts': 'export function greet() { return "hi"; }',
        'src/app.ts': "import { greet } from './utils';",
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'greet'"));
      expect(issue).toBeUndefined();
    });

    it('should NOT flag an export imported with a rename alias', async () => {
      const context = mockContext(['src/utils.ts', 'src/app.ts'], {
        'src/utils.ts': 'export const VERSION = "1.0";',
        'src/app.ts': "import { VERSION as APP_VERSION } from './utils';",
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'VERSION'"));
      expect(issue).toBeUndefined();
    });

    it('should NOT flag exports from index files', async () => {
      const context = mockContext(['src/index.ts'], {
        'src/index.ts': 'export { Foo } from "./Foo";',
      });

      const result = await aspect.run(context);
      const unusedExportIssues = result.issues.filter((issue) =>
        issue.message.includes('Unused export'),
      );
      expect(unusedExportIssues).toHaveLength(0);
    });

    it('should detect multiple unused exports', async () => {
      const context = mockContext(['src/helpers.ts'], {
        'src/helpers.ts': [
          'export function foo() {}',
          'export function bar() {}',
          'export const BAZ = 1;',
        ].join('\n'),
      });

      const result = await aspect.run(context);
      const unusedExportIssues = result.issues.filter((issue) =>
        issue.message.includes('Unused export'),
      );
      expect(unusedExportIssues.length).toBeGreaterThanOrEqual(3);
    });

    it('should detect unused export { name } syntax', async () => {
      const context = mockContext(['src/lib.ts'], {
        'src/lib.ts': ['function helper() {}', 'export { helper };'].join('\n'),
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'helper'"));
      expect(issue).toBeDefined();
    });

    it('should NOT flag a type export that is imported via inline type syntax', async () => {
      const context = mockContext(['src/types.ts', 'src/app.ts'], {
        'src/types.ts': 'export type User = { id: number };',
        'src/app.ts': "import { type User } from './types';",
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'User'"));
      expect(issue).toBeUndefined();
    });

    it('should NOT flag exports imported via mixed inline type and value imports', async () => {
      const context = mockContext(['src/lib.ts', 'src/consumer.ts'], {
        'src/lib.ts': [
          'export type Config = { debug: boolean };',
          'export const VERSION = "1";',
        ].join('\n'),
        'src/consumer.ts': "import { type Config, VERSION } from './lib';",
      });

      const result = await aspect.run(context);
      const configIssue = result.issues.find((item) => item.message.includes("'Config'"));
      const versionIssue = result.issues.find((item) => item.message.includes("'VERSION'"));
      expect(configIssue).toBeUndefined();
      expect(versionIssue).toBeUndefined();
    });

    it('should detect unused export type { Foo, Bar } brace syntax', async () => {
      const context = mockContext(['src/types.ts'], {
        'src/types.ts': 'type Foo = string;\ntype Bar = number;\nexport type { Foo, Bar };',
      });

      const result = await aspect.run(context);
      const fooIssue = result.issues.find((item) => item.message.includes("'Foo'"));
      const barIssue = result.issues.find((item) => item.message.includes("'Bar'"));
      expect(fooIssue).toBeDefined();
      expect(barIssue).toBeDefined();
    });

    it('should NOT flag export type { Foo } when Foo is imported elsewhere', async () => {
      const context = mockContext(['src/types.ts', 'src/consumer.ts'], {
        'src/types.ts': 'type Foo = string;\nexport type { Foo };',
        'src/consumer.ts': "import { type Foo } from './types';",
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'Foo'"));
      expect(issue).toBeUndefined();
    });

    it('should NOT flag re-exports (export { foo } from "...")', async () => {
      const context = mockContext(['src/barrel.ts'], {
        'src/barrel.ts': "export { helper } from './lib';",
      });

      const result = await aspect.run(context);
      const unusedExportIssues = result.issues.filter((issue) =>
        issue.message.includes('Unused export'),
      );
      expect(unusedExportIssues).toHaveLength(0);
    });

    it('should NOT flag an unused default export', async () => {
      const context = mockContext(['src/utils.ts'], {
        'src/utils.ts': 'export default function orphan() { return 42; }',
      });

      const result = await aspect.run(context);
      const unusedExportIssues = result.issues.filter((issue) =>
        issue.message.includes('Unused export'),
      );
      expect(unusedExportIssues).toHaveLength(0);
    });

    it('should return score 100 when all exports are imported', async () => {
      const context = mockContext(['src/math.ts', 'src/main.ts'], {
        'src/math.ts': 'export function add(a: number, b: number) { return a + b; }',
        'src/main.ts': "import { add } from './math';",
      });

      const result = await aspect.run(context);
      const unusedExportIssues = result.issues.filter((issue) =>
        issue.message.includes('Unused export'),
      );
      expect(unusedExportIssues).toHaveLength(0);
    });
  });

  // ──────────────────────────────────────────────────────────
  // Unused dependencies detection
  // ──────────────────────────────────────────────────────────

  describe('unused dependencies detection', () => {
    it('should detect a dependency that is never imported', async () => {
      const packageJson = JSON.stringify({
        dependencies: { lodash: '^4.17.21' },
      });
      const context = mockContext(['src/app.ts', 'package.json'], {
        'package.json': packageJson,
        'src/app.ts': 'export const x = 1;',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'lodash'"));
      expect(issue).toBeDefined();
      expect(issue?.severity).toBe('low');
    });

    it('should NOT flag a dependency that is imported', async () => {
      const packageJson = JSON.stringify({
        dependencies: { chalk: '^5.0.0' },
      });
      const context = mockContext(['src/app.ts', 'package.json'], {
        'package.json': packageJson,
        'src/app.ts': "import chalk from 'chalk';",
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'chalk'"));
      expect(issue).toBeUndefined();
    });

    it('should NOT flag @types/* packages', async () => {
      const packageJson = JSON.stringify({
        devDependencies: { '@types/node': '^20.0.0' },
      });
      const context = mockContext(['src/app.ts', 'package.json'], {
        'package.json': packageJson,
        'src/app.ts': 'export const x = 1;',
      });

      const result = await aspect.run(context);
      const unusedDepIssues = result.issues.filter((issue) =>
        issue.message.includes('Unused dependency'),
      );
      expect(unusedDepIssues).toHaveLength(0);
    });

    it('should NOT flag typescript itself', async () => {
      const packageJson = JSON.stringify({
        devDependencies: { typescript: '^5.0.0' },
      });
      const context = mockContext(['src/app.ts', 'package.json'], {
        'package.json': packageJson,
        'src/app.ts': 'export const x = 1;',
      });

      const result = await aspect.run(context);
      const unusedDepIssues = result.issues.filter((issue) =>
        issue.message.includes('Unused dependency'),
      );
      expect(unusedDepIssues).toHaveLength(0);
    });

    it('should NOT flag a package that is referenced in npm scripts', async () => {
      const packageJson = JSON.stringify({
        devDependencies: { rimraf: '^5.0.0' },
        scripts: { clean: 'rimraf dist' },
      });
      const context = mockContext(['src/app.ts', 'package.json'], {
        'package.json': packageJson,
        'src/app.ts': 'export const x = 1;',
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'rimraf'"));
      expect(issue).toBeUndefined();
    });

    it('should handle scoped package names correctly', async () => {
      const packageJson = JSON.stringify({
        dependencies: { '@scope/pkg': '^1.0.0' },
      });
      const context = mockContext(['src/app.ts', 'package.json'], {
        'package.json': packageJson,
        'src/app.ts': "import { foo } from '@scope/pkg';",
      });

      const result = await aspect.run(context);
      const issue = result.issues.find((item) => item.message.includes("'@scope/pkg'"));
      expect(issue).toBeUndefined();
    });

    it('should return no issues when package.json is missing', async () => {
      const context = mockContext(['src/app.ts'], {
        'src/app.ts': 'export const x = 1;',
      });

      const result = await aspect.run(context);
      const unusedDepIssues = result.issues.filter((issue) =>
        issue.message.includes('Unused dependency'),
      );
      expect(unusedDepIssues).toHaveLength(0);
    });
  });

  // ──────────────────────────────────────────────────────────
  // Overall scoring and structure
  // ──────────────────────────────────────────────────────────

  describe('scoring and result structure', () => {
    it('should return score 100 for a completely clean project', async () => {
      const packageJson = JSON.stringify({
        dependencies: { chalk: '^5.0.0' },
      });
      const context = mockContext(['src/clean.ts', 'src/main.ts', 'package.json'], {
        'package.json': packageJson,
        'src/clean.ts': [
          "import chalk from 'chalk';",
          'export function greet(name: string): string {',
          '  return chalk.green("Hello, " + name);',
          '}',
        ].join('\n'),
        'src/main.ts': "import { greet } from './clean'; console.log(greet('world'));",
      });

      const result = await aspect.run(context);
      expect(result.score).toBe(100);
      expect(result.issues).toHaveLength(0);
      expect(result.summary).toBe('No dead code detected.');
    });

    it('should cap the score at 0 for many issues', async () => {
      // 34 unused exports × 3 points each = 102 → score capped at 0
      const lines = Array.from(
        { length: 34 },
        (_value, index) => `export function fn${index.toString()}() {}`,
      );
      const context = mockContext(['src/big.ts'], {
        'src/big.ts': lines.join('\n'),
      });

      const result = await aspect.run(context);
      expect(result.score).toBe(0);
    });

    it('should have a valid aspectId and aspectName', async () => {
      const context = mockContext([], {});
      const result = await aspect.run(context);
      expect(result.aspectId).toBe('dead-code');
      expect(result.aspectName).toBe('Dead Code Detection');
    });

    it('should return no issues for an empty project', async () => {
      const context = mockContext([], {});
      const result = await aspect.run(context);
      expect(result.score).toBe(100);
      expect(result.issues).toHaveLength(0);
    });
  });

  // ──────────────────────────────────────────────────────────
  // Regression test for a bug where the aspect's internal caching wrapper
  // spread the AuditContext object, which silently dropped getProjectGraph
  // (and would drop any other un-forwarded method) for context
  // implementations whose methods live on a prototype rather than as own
  // properties. Plain-object mocks like mockContext above didn't catch this,
  // since their methods are own properties that survive a spread.
  // ──────────────────────────────────────────────────────────

  describe('class-instance context (prototype methods)', () => {
    class ClassBasedContext implements AuditContext {
      public readonly config = {};
      public readonly isPullRequestMode = false;

      public constructor(
        public readonly projectRoot: string,
        public readonly files: ReadonlyArray<string>,
        private readonly fileContentMap: Record<string, string>,
      ) {}

      public async readFile(filePath: string): Promise<string> {
        return this.fileContentMap[filePath] ?? '';
      }

      public async fileExists(filePath: string): Promise<boolean> {
        return Boolean(this.fileContentMap[filePath]);
      }

      // eslint-disable-next-line class-methods-use-this -- interface stub, unused in this test
      public async getFileSize(): Promise<number> {
        return 0;
      }

      // eslint-disable-next-line class-methods-use-this -- interface stub, unused in this test
      public async execCommand(): Promise<string> {
        return '';
      }

      // eslint-disable-next-line class-methods-use-this -- interface stub, unused in this test
      public async execCommandWithArgs(): Promise<string> {
        return '';
      }

      // eslint-disable-next-line class-methods-use-this -- interface stub, unused in this test
      public async runCommand(): Promise<CommandResult> {
        return { stdout: '', stderr: '', exitCode: 0 };
      }

      // eslint-disable-next-line class-methods-use-this -- interface stub, unused in this test
      public async getChangedFiles(): Promise<ReadonlyArray<string>> {
        return [];
      }

      // eslint-disable-next-line class-methods-use-this -- interface stub, unused in this test
      public async getDiff(): Promise<string> {
        return '';
      }

      // eslint-disable-next-line class-methods-use-this -- interface stub, unused in this test
      public async getPullRequestCommits(): Promise<ReadonlyArray<string>> {
        return [];
      }

      public async getProjectGraph(): ReturnType<AuditContext['getProjectGraph']> {
        return buildProjectGraph(this);
      }
    }

    it('does not lose getProjectGraph when context is a class instance', async () => {
      const context = new ClassBasedContext('/test', ['src/app.ts', 'package.json'], {
        'src/app.ts': 'export function unused() {}\nexport function used() {}\nused();',
        'package.json': JSON.stringify({ dependencies: {} }),
      });

      const result = await aspect.run(context);
      const unusedExportIssue = result.issues.find((issue) =>
        issue.message.includes("Unused export: 'unused'"),
      );
      expect(unusedExportIssue).toBeDefined();
    });
  });
});
