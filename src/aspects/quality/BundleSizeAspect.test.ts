import { describe, it, expect } from 'vitest';

import { BundleSizeAspect } from './BundleSizeAspect';
import { type AuditContext } from '../../types';

describe('BundleSizeAspect', () => {
  const aspect = new BundleSizeAspect();

  const mockContext = (
    files: ReadonlyArray<string>,
    fileContentMap: Readonly<Record<string, string>> = {},
    commandOutputMap: Readonly<Record<string, string>> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (filePath: string): Promise<string> => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string): Promise<boolean> =>
        filePath in fileContentMap || files.includes(filePath),
      execCommand: async (command: string): Promise<string> => commandOutputMap[command] ?? '',
      execCommandWithArgs: async (
        command: string,
        commandArguments: ReadonlyArray<string>,
      ): Promise<string> => {
        const fullCommand = `${command} ${commandArguments.join(' ')}`;
        return commandOutputMap[fullCommand] ?? '';
      },
      getChangedFiles: async (): Promise<ReadonlyArray<string>> => [],
      getDiff: async (): Promise<string> => '',
      config: {},
    }) as unknown as AuditContext;

  const mockPrContext = (
    changedFiles: ReadonlyArray<string>,
    files: ReadonlyArray<string>,
    fileContentMap: Readonly<Record<string, string>> = {},
    commandOutputMap: Readonly<Record<string, string>> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: true,
      readFile: async (filePath: string): Promise<string> => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string): Promise<boolean> =>
        filePath in fileContentMap || files.includes(filePath),
      execCommand: async (command: string): Promise<string> => commandOutputMap[command] ?? '',
      execCommandWithArgs: async (
        command: string,
        commandArguments: ReadonlyArray<string>,
      ): Promise<string> => {
        const fullCommand = `${command} ${commandArguments.join(' ')}`;
        return commandOutputMap[fullCommand] ?? '';
      },
      getChangedFiles: async (): Promise<ReadonlyArray<string>> => changedFiles,
      getDiff: async (): Promise<string> => '',
      config: {},
    }) as unknown as AuditContext;

  it('should return score 0 when package.json is missing', async () => {
    const context = mockContext([]);
    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toBe('Missing package.json');
  });

  it('should return score 100 when no production dependencies exist', async () => {
    const context = mockContext(['package.json'], {
      'package.json': JSON.stringify({ devDependencies: { vitest: '^1.0.0' } }),
    });
    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toContain('No production dependencies');
  });

  it('should detect known problematic packages (moment)', async () => {
    const context = mockContext(['package.json'], {
      'package.json': JSON.stringify({
        dependencies: { moment: '^2.29.0', react: '^18.0.0' },
      }),
    });
    const result = await aspect.run(context);

    expect(result.score).toBeLessThan(100);
    const momentIssue = result.issues.find((issue) => issue.message.includes('moment.js'));
    expect(momentIssue).toBeDefined();
    expect(momentIssue?.severity).toBe('high');
    expect(momentIssue?.recommendation).toContain('date-fns');
  });

  it('should detect known problematic packages (lodash)', async () => {
    const context = mockContext(['package.json'], {
      'package.json': JSON.stringify({
        dependencies: { lodash: '^4.17.0' },
      }),
    });
    const result = await aspect.run(context);

    expect(result.score).toBeLessThan(100);
    const lodashIssue = result.issues.find((issue) => issue.message.includes('lodash'));
    expect(lodashIssue).toBeDefined();
    expect(lodashIssue?.severity).toBe('medium');
    expect(lodashIssue?.recommendation).toContain('lodash-es');
  });

  it('should not flag lodash-es as problematic', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { 'lodash-es': '^4.17.0' },
        }),
        'node_modules/lodash-es/package.json': JSON.stringify({
          name: 'lodash-es',
          module: 'lodash.js',
        }),
      },
      {
        'du -sk node_modules/lodash-es': '80\tnode_modules/lodash-es',
      },
    );
    const result = await aspect.run(context);

    const lodashIssue = result.issues.find(
      (issue) => issue.message.includes('lodash') && issue.severity === 'medium',
    );
    expect(lodashIssue).toBeUndefined();
  });

  it('should detect large dependencies', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { 'large-lib': '^1.0.0' },
        }),
        'node_modules/large-lib/package.json': JSON.stringify({
          name: 'large-lib',
          module: 'dist/index.mjs',
        }),
      },
      {
        'du -sk node_modules/large-lib': '512\tnode_modules/large-lib',
      },
    );
    const result = await aspect.run(context);

    expect(result.score).toBeLessThan(100);
    const largeIssue = result.issues.find((issue) => issue.message.includes('Large dependency'));
    expect(largeIssue).toBeDefined();
    expect(largeIssue?.message).toContain('512KB');
  });

  it('should detect dependencies without ESM support', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { 'cjs-only': '^1.0.0' },
        }),
        'node_modules/cjs-only/package.json': JSON.stringify({
          name: 'cjs-only',
          main: 'index.js',
        }),
      },
      {
        'du -sk node_modules/cjs-only': '50\tnode_modules/cjs-only',
      },
    );
    const result = await aspect.run(context);

    expect(result.score).toBeLessThan(100);
    const esmIssue = result.issues.find((issue) => issue.message.includes('No ES module support'));
    expect(esmIssue).toBeDefined();
    expect(esmIssue?.message).toContain('cjs-only');
  });

  it('should recognize ESM support via module field', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { 'esm-lib': '^1.0.0' },
        }),
        'node_modules/esm-lib/package.json': JSON.stringify({
          name: 'esm-lib',
          module: 'dist/index.mjs',
        }),
      },
      {
        'du -sk node_modules/esm-lib': '50\tnode_modules/esm-lib',
      },
    );
    const result = await aspect.run(context);

    const esmIssue = result.issues.find((issue) => issue.message.includes('No ES module support'));
    expect(esmIssue).toBeUndefined();
  });

  it('should recognize ESM support via type: module', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { 'type-module-lib': '^1.0.0' },
        }),
        'node_modules/type-module-lib/package.json': JSON.stringify({
          name: 'type-module-lib',
          type: 'module',
        }),
      },
      {
        'du -sk node_modules/type-module-lib': '30\tnode_modules/type-module-lib',
      },
    );
    const result = await aspect.run(context);

    const esmIssue = result.issues.find((issue) =>
      issue.message.includes('No ES module support: type-module-lib'),
    );
    expect(esmIssue).toBeUndefined();
  });

  it('should recognize ESM support via exports with import condition', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { 'exports-lib': '^1.0.0' },
        }),
        'node_modules/exports-lib/package.json': JSON.stringify({
          name: 'exports-lib',
          exports: { '.': { import: './dist/index.mjs', require: './dist/index.cjs' } },
        }),
      },
      {
        'du -sk node_modules/exports-lib': '40\tnode_modules/exports-lib',
      },
    );
    const result = await aspect.run(context);

    const esmIssue = result.issues.find((issue) =>
      issue.message.includes('No ES module support: exports-lib'),
    );
    expect(esmIssue).toBeUndefined();
  });

  it('should return score 100 for clean dependencies', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { react: '^18.0.0' },
        }),
        'node_modules/react/package.json': JSON.stringify({
          name: 'react',
          exports: { '.': { import: './index.mjs' } },
        }),
      },
      {
        'du -sk node_modules/react': '50\tnode_modules/react',
      },
    );
    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should skip analysis in PR mode when no dependency files changed', async () => {
    const context = mockPrContext(['src/index.ts'], ['package.json', 'node_modules']);
    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toContain('No dependency changes');
  });

  it('should run analysis in PR mode when package.json changed', async () => {
    const context = mockPrContext(['package.json'], ['package.json'], {
      'package.json': JSON.stringify({
        dependencies: { moment: '^2.29.0' },
      }),
    });
    const result = await aspect.run(context);

    expect(result.score).toBeLessThan(100);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('should run analysis in PR mode when pnpm-lock.yaml changed', async () => {
    const context = mockPrContext(['pnpm-lock.yaml'], ['package.json'], {
      'package.json': JSON.stringify({
        dependencies: { moment: '^2.29.0' },
      }),
    });
    const result = await aspect.run(context);

    expect(result.score).toBeLessThan(100);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('should run analysis in PR mode when npm-shrinkwrap.json changed', async () => {
    const context = mockPrContext(['npm-shrinkwrap.json'], ['package.json'], {
      'package.json': JSON.stringify({
        dependencies: { moment: '^2.29.0' },
      }),
    });
    const result = await aspect.run(context);

    expect(result.score).toBeLessThan(100);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  it('should show info issue when node_modules is not installed', async () => {
    const context = mockContext(['package.json'], {
      'package.json': JSON.stringify({
        dependencies: { react: '^18.0.0' },
      }),
    });
    const result = await aspect.run(context);

    const infoIssue = result.issues.find((issue) => issue.message.includes('node_modules'));
    expect(infoIssue).toBeDefined();
    expect(infoIssue?.severity).toBe('info');
  });

  it('should emit info issue and skip size scoring when du command fails', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { 'some-lib': '^1.0.0' },
        }),
        'node_modules/some-lib/package.json': JSON.stringify({
          name: 'some-lib',
          module: 'index.mjs',
        }),
      },
      {
        'du -sk node_modules/some-lib': 'du: cannot access node_modules/some-lib: No such file',
      },
    );
    const result = await aspect.run(context);

    const sizeFailureIssue = result.issues.find((issue) =>
      issue.message.includes('Size estimation failed'),
    );
    expect(sizeFailureIssue).toBeDefined();
    expect(sizeFailureIssue?.severity).toBe('info');

    const largeDepIssue = result.issues.find((issue) => issue.message.includes('Large dependency'));
    expect(largeDepIssue).toBeUndefined();

    expect(result.details).toContain('Size estimation unavailable');
  });

  it('should skip size scoring when du returns empty output', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { 'some-lib': '^1.0.0' },
        }),
        'node_modules/some-lib/package.json': JSON.stringify({
          name: 'some-lib',
          module: 'index.mjs',
        }),
      },
      {
        'du -sk node_modules/some-lib': '',
      },
    );
    const result = await aspect.run(context);

    const sizeFailureIssue = result.issues.find((issue) =>
      issue.message.includes('Size estimation failed'),
    );
    expect(sizeFailureIssue).toBeDefined();
    expect(sizeFailureIssue?.severity).toBe('info');
    expect(result.details).toContain('Size estimation unavailable');
  });

  it('should calculate total dependency size', async () => {
    const context = mockContext(
      ['package.json', 'node_modules'],
      {
        'package.json': JSON.stringify({
          dependencies: { 'lib-a': '^1.0.0', 'lib-b': '^2.0.0' },
        }),
        'node_modules/lib-a/package.json': JSON.stringify({
          name: 'lib-a',
          module: 'index.mjs',
        }),
        'node_modules/lib-b/package.json': JSON.stringify({
          name: 'lib-b',
          module: 'index.mjs',
        }),
      },
      {
        'du -sk node_modules/lib-a': '200\tnode_modules/lib-a',
        'du -sk node_modules/lib-b': '300\tnode_modules/lib-b',
      },
    );
    const result = await aspect.run(context);

    expect(result.details).toContain('500KB');
  });

  it('should detect jquery as known problematic package', async () => {
    const context = mockContext(['package.json'], {
      'package.json': JSON.stringify({
        dependencies: { jquery: '^3.0.0' },
      }),
    });
    const result = await aspect.run(context);

    const jqueryIssue = result.issues.find((issue) => issue.message.includes('jQuery'));
    expect(jqueryIssue).toBeDefined();
    expect(jqueryIssue?.severity).toBe('high');
  });

  it('should handle invalid package.json gracefully', async () => {
    const context = mockContext(['package.json'], {
      'package.json': 'not valid json {{{',
    });
    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('Invalid package.json format');
  });
});
