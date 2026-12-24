import { describe, it, expect } from 'vitest';

import {
  buildProjectGraph,
  compilerConfigFingerprint,
  loadCompilerOptions,
  resolveSpecifier,
} from './projectGraph';
import { createFakeAuditContext } from '../testUtils/fakeAuditContext';
import { type AuditContext } from '../types';

describe('buildProjectGraph', () => {
  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => Boolean(fileContentMap[filePath]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
      config: {},
    }) as unknown as AuditContext;

  it('resolves a relative import to its target file', async () => {
    const context = mockContext(['src/a.ts', 'src/b.ts'], {
      'src/a.ts': "import { b } from './b';\nexport const a = b;",
      'src/b.ts': 'export const b = 1;',
    });

    const graph = await buildProjectGraph(context);
    const moduleA = graph.modules.get('src/a.ts');
    expect(moduleA?.imports).toHaveLength(1);
    expect(moduleA?.imports[0]?.resolvedPath).toBe('src/b.ts');
    expect(moduleA?.imports[0]?.importedNames).toEqual(['b']);
  });

  it('resolves imports from a directory to its index file', async () => {
    const context = mockContext(['src/a.ts', 'src/lib/index.ts'], {
      'src/a.ts': "import { thing } from './lib';",
      'src/lib/index.ts': 'export const thing = 1;',
    });

    const graph = await buildProjectGraph(context);
    const moduleA = graph.modules.get('src/a.ts');
    expect(moduleA?.imports[0]?.resolvedPath).toBe('src/lib/index.ts');
  });

  it('records unresolved relative imports separately', async () => {
    const context = mockContext(['src/a.ts'], {
      'src/a.ts': "import { missing } from './does-not-exist';",
    });

    const graph = await buildProjectGraph(context);
    const moduleA = graph.modules.get('src/a.ts');
    expect(moduleA?.imports).toHaveLength(0);
    expect(moduleA?.unresolvedImports).toEqual(['./does-not-exist']);
  });

  it('ignores package imports (non-relative specifiers)', async () => {
    const context = mockContext(['src/a.ts'], {
      'src/a.ts': "import chalk from 'chalk';",
    });

    const graph = await buildProjectGraph(context);
    const moduleA = graph.modules.get('src/a.ts');
    expect(moduleA?.imports).toHaveLength(0);
    expect(moduleA?.unresolvedImports).toHaveLength(0);
  });

  it('records every import that does not resolve to a project file, with its line', async () => {
    const context = mockContext(['src/a.ts'], {
      'src/a.ts': [
        "import chalk from 'chalk';",
        "import path from 'node:path';",
        "export { merge } from 'lodash/merge';",
        "import { missing } from './does-not-exist';",
      ].join('\n'),
    });

    const graph = await buildProjectGraph(context);
    const moduleA = graph.modules.get('src/a.ts');
    expect(moduleA?.nonProjectImports).toEqual([
      { specifier: 'chalk', line: 1 },
      { specifier: 'node:path', line: 2 },
      // Import declarations are collected before `export … from` re-exports.
      { specifier: './does-not-exist', line: 4 },
      { specifier: 'lodash/merge', line: 3 },
    ]);
    expect(moduleA?.unresolvedImports).toEqual(['./does-not-exist']);
  });

  it('resolves imports against resolvableFiles without adding them as modules', async () => {
    const context = mockContext(['src/a.ts'], {
      'src/a.ts': "import { b } from './b';",
    });

    const graph = await buildProjectGraph(context, { resolvableFiles: ['src/b.ts'] });
    const moduleA = graph.modules.get('src/a.ts');
    expect(moduleA?.imports[0]?.resolvedPath).toBe('src/b.ts');
    expect(moduleA?.unresolvedImports).toHaveLength(0);
    expect(graph.modules.has('src/b.ts')).toBe(false);
  });

  it('collects named exports declared in the file', async () => {
    const context = mockContext(['src/a.ts'], {
      'src/a.ts': 'export function foo() {}\nexport const bar = 1;',
    });

    const graph = await buildProjectGraph(context);
    const names = graph.modules.get('src/a.ts')?.exports.map((entry) => entry.name);
    expect(names).toEqual(expect.arrayContaining(['foo', 'bar']));
  });

  it("excludes re-exports from a file's own export list", async () => {
    const context = mockContext(['src/barrel.ts'], {
      'src/barrel.ts': "export { helper } from './lib';",
    });

    const graph = await buildProjectGraph(context);
    expect(graph.modules.get('src/barrel.ts')?.exports).toHaveLength(0);
  });

  it('detects a two-file circular dependency', async () => {
    const context = mockContext(['src/a.ts', 'src/b.ts'], {
      'src/a.ts': "import { b } from './b';\nexport const a = 1;",
      'src/b.ts': "import { a } from './a';\nexport const b = 2;",
    });

    const graph = await buildProjectGraph(context);
    expect(graph.circularDependencies.length).toBeGreaterThan(0);
  });

  it('reports no cycles for acyclic imports', async () => {
    const context = mockContext(['src/a.ts', 'src/b.ts'], {
      'src/a.ts': "import { b } from './b';",
      'src/b.ts': 'export const b = 1;',
    });

    const graph = await buildProjectGraph(context);
    expect(graph.circularDependencies).toHaveLength(0);
  });

  it('resolves a directory import to an .mjs/.cjs index file', async () => {
    const context = mockContext(['src/a.ts', 'src/lib/index.mjs'], {
      'src/a.ts': "import { thing } from './lib';",
      'src/lib/index.mjs': 'export const thing = 1;',
    });

    const graph = await buildProjectGraph(context);
    expect(graph.modules.get('src/a.ts')?.imports[0]?.resolvedPath).toBe('src/lib/index.mjs');
  });

  it('treats a re-export as a dependency edge', async () => {
    const context = mockContext(['src/barrel.ts', 'src/lib.ts'], {
      'src/barrel.ts': "export { helper } from './lib';",
      'src/lib.ts': 'export function helper() {}',
    });

    const graph = await buildProjectGraph(context);
    const barrel = graph.modules.get('src/barrel.ts');
    expect(barrel?.imports).toHaveLength(1);
    expect(barrel?.imports[0]?.resolvedPath).toBe('src/lib.ts');
    expect(barrel?.imports[0]?.importedNames).toEqual(['helper']);
  });

  it('detects a cycle that passes through a re-export barrel file', async () => {
    const context = mockContext(['src/a.ts', 'src/barrel.ts', 'src/b.ts'], {
      'src/a.ts': "import { b } from './barrel';\nexport const a = 1;",
      'src/barrel.ts': "export { b } from './b';",
      'src/b.ts': "import { a } from './a';\nexport const b = 2;",
    });

    const graph = await buildProjectGraph(context);
    expect(graph.circularDependencies.length).toBeGreaterThan(0);
  });

  it('resolves a tsconfig path alias import', async () => {
    const context = mockContext(['src/a.ts', 'src/lib/thing.ts', 'tsconfig.json'], {
      'src/a.ts': "import { thing } from '@lib/thing';",
      'src/lib/thing.ts': 'export const thing = 1;',
      'tsconfig.json': JSON.stringify({
        compilerOptions: { baseUrl: '.', paths: { '@lib/*': ['src/lib/*'] } },
      }),
    });

    const graph = await buildProjectGraph(context);
    expect(graph.modules.get('src/a.ts')?.imports[0]?.resolvedPath).toBe('src/lib/thing.ts');
  });

  it('leaves an unmatched non-relative import ignored even with a tsconfig present', async () => {
    const context = mockContext(['src/a.ts', 'tsconfig.json'], {
      'src/a.ts': "import chalk from 'chalk';",
      'tsconfig.json': JSON.stringify({
        compilerOptions: { baseUrl: '.', paths: { '@lib/*': ['src/lib/*'] } },
      }),
    });

    const graph = await buildProjectGraph(context);
    const moduleA = graph.modules.get('src/a.ts');
    expect(moduleA?.imports).toHaveLength(0);
    expect(moduleA?.unresolvedImports).toHaveLength(0);
  });
});

describe('loadCompilerOptions', () => {
  const load = (fileContents: Record<string, string>): ReturnType<typeof loadCompilerOptions> =>
    loadCompilerOptions(createFakeAuditContext({ fileContents }));

  it('inherits paths from a local extends chain, relative to the config that defines them', async () => {
    const options = await load({
      'tsconfig.json': JSON.stringify({ extends: './configs/base.json' }),
      'configs/base.json': JSON.stringify({
        extends: ['./strict'],
        compilerOptions: { paths: { '@/*': ['../src/*'] } },
      }),
      'configs/strict.json': JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } }),
    });
    expect(options.isVerbatimModuleSyntax).toBe(true);
    expect(options.pathAliases?.baseUrl).toBe('configs');
    expect(options.pathAliases?.paths.get('@/*')).toEqual(['../src/*']);
  });

  it('lets a config override what it extends and resolves its baseUrl from its own directory', async () => {
    const options = await load({
      'tsconfig.json': JSON.stringify({
        extends: './tsconfig.base.json',
        compilerOptions: { baseUrl: './src', verbatimModuleSyntax: false },
      }),
      'tsconfig.base.json': JSON.stringify({
        compilerOptions: { paths: { '~/*': ['*'] }, verbatimModuleSyntax: true },
      }),
    });
    expect(options).toEqual({
      isVerbatimModuleSyntax: false,
      pathAliases: {
        baseUrl: 'src',
        paths: new Map([['~/*', ['*']]]),
        bareSpecifierBase: 'src',
      },
    });
  });

  it('falls back to jsconfig.json and ignores package extends', async () => {
    const options = await load({
      'jsconfig.json': JSON.stringify({
        extends: '@tsconfig/next',
        compilerOptions: { paths: { '@/*': ['./*'] } },
      }),
    });
    expect(options.pathAliases).toEqual({ baseUrl: '.', paths: new Map([['@/*', ['./*']]]) });
  });

  it('picks an exact pattern, then the longest wildcard prefix, with infix wildcards', async () => {
    const context = createFakeAuditContext({
      fileContents: {
        'tsconfig.json': JSON.stringify({
          compilerOptions: {
            paths: {
              '@/*': ['./src/*'],
              '@/ui/*': ['./design/*'],
              '@/features/*/data': ['./features/*/data/index'],
              '@config': ['./config/main'],
            },
          },
        }),
      },
    });
    const { pathAliases } = await loadCompilerOptions(context);
    const knownFiles = new Set([
      'src/ui/widget.ts',
      'design/widget.ts',
      'features/cart/data/index.ts',
      'config/main.ts',
    ]);
    const resolve = (specifier: string): string | undefined =>
      resolveSpecifier('app/page.tsx', specifier, knownFiles, pathAliases);
    expect(resolve('@/ui/widget')).toBe('design/widget.ts');
    expect(resolve('@/features/cart/data')).toBe('features/cart/data/index.ts');
    expect(resolve('@config')).toBe('config/main.ts');
  });

  it('resolves bare specifiers against an explicit baseUrl without paths', async () => {
    const context = createFakeAuditContext({
      fileContents: { 'tsconfig.json': JSON.stringify({ compilerOptions: { baseUrl: '.' } }) },
    });
    const { pathAliases } = await loadCompilerOptions(context);
    const knownFiles = new Set(['lib/value.ts']);
    expect(resolveSpecifier('app/page.tsx', 'lib/value', knownFiles, pathAliases)).toBe(
      'lib/value.ts',
    );
    expect(resolveSpecifier('app/page.tsx', 'react', knownFiles, pathAliases)).toBeUndefined();
  });
});

describe('loadCompilerOptions with unusual configs', () => {
  it('ignores malformed extends and compilerOptions values instead of throwing', async () => {
    for (const config of [
      { extends: 42 },
      { extends: [42, './base'] },
      { compilerOptions: { baseUrl: 7, paths: { '@/*': 'src/*' } } },
      { compilerOptions: 'strict' },
      [],
    ]) {
      const options = await loadCompilerOptions(
        createFakeAuditContext({
          fileContents: {
            'tsconfig.json': JSON.stringify(config),
            'base.json': JSON.stringify({ compilerOptions: { verbatimModuleSyntax: true } }),
          },
        }),
      );
      expect(options.isVerbatimModuleSyntax, JSON.stringify(config)).toBe(
        JSON.stringify(config).includes('./base'),
      );
    }
  });

  it('maps an alias from a monorepo root config back to a project-relative file', async () => {
    const context = createFakeAuditContext({
      projectRoot: '/repo/apps/web',
      fileContents: {
        'tsconfig.json': JSON.stringify({ extends: '../../tsconfig.base.json' }),
        '../../tsconfig.base.json': JSON.stringify({
          compilerOptions: { baseUrl: '.', paths: { '@web/*': ['apps/web/src/*'] } },
        }),
        'src/value.ts': '',
      },
    });
    const options = await loadCompilerOptions(context);
    const knownFiles = new Set(['src/value.ts']);
    expect(resolveSpecifier('src/a.ts', '@web/value', knownFiles, options.pathAliases)).toBe(
      'src/value.ts',
    );
    expect(
      resolveSpecifier('src/a.ts', 'apps/web/src/value', knownFiles, options.pathAliases),
    ).toBe('src/value.ts');
  });

  it('fingerprints every config file of the extends chain', async () => {
    const fingerprint = (base: string): Promise<string> =>
      compilerConfigFingerprint(
        createFakeAuditContext({
          fileContents: {
            'tsconfig.json': JSON.stringify({ extends: '../tsconfig.base.json' }),
            '../tsconfig.base.json': base,
          },
        }),
      );
    expect(await fingerprint('{}')).not.toBe(await fingerprint('{"compilerOptions":{}}'));
  });
});

describe('resolveSpecifier directory imports', () => {
  it('keeps directory intent and normalizes the project-root index', () => {
    const knownFiles = new Set(['lib.js', 'lib/index.js', 'index.js', 'src/a.js']);
    expect(resolveSpecifier('src/a.js', '../lib/', knownFiles, undefined)).toBe('lib/index.js');
    expect(resolveSpecifier('src/a.js', '../lib', knownFiles, undefined)).toBe('lib.js');
    expect(resolveSpecifier('src/a.js', '..', knownFiles, undefined)).toBe('index.js');
    expect(resolveSpecifier('src/a.js', '../', knownFiles, undefined)).toBe('index.js');
  });
});
