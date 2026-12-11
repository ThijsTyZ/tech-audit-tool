import { describe, expect, it } from 'vitest';

import {
  buildLockfileGraph,
  collectReachableLocators,
  type LockfileDependencyGraph,
  parsePnpmKey,
  toPackageIdentifiers,
} from './lockfileGraph';
import { type LockfileInfo, type LockfileType } from './lockfiles';

const lockfileFileNames: Readonly<Record<LockfileType, string>> = {
  npm: 'package-lock.json',
  yarn: 'yarn.lock',
  pnpm: 'pnpm-lock.yaml',
};

const lockfileOf = (type: LockfileType, content: string): LockfileInfo => ({
  type,
  fileName: lockfileFileNames[type],
  content,
  isInMonorepoRoot: false,
  projectRelativePath: '',
  filePathFromProjectRoot: 'lockfile',
});

const buildGraph = (type: LockfileType, content: string): LockfileDependencyGraph => {
  const graph = buildLockfileGraph(lockfileOf(type, content));
  if (graph === undefined) {
    throw new Error('expected the lockfile to parse');
  }
  return graph;
};

const closureOf = (
  graph: LockfileDependencyGraph,
  roots: ReadonlyArray<string>,
): ReadonlyArray<string> =>
  [...toPackageIdentifiers(graph, collectReachableLocators(graph, roots))].toSorted(
    (first, second) => first.localeCompare(second),
  );

describe('buildLockfileGraph', () => {
  it('returns undefined for an unparseable npm or pnpm lockfile', () => {
    expect(buildLockfileGraph(lockfileOf('npm', '{not json'))).toBeUndefined();
    expect(buildLockfileGraph(lockfileOf('pnpm', 'a: [unclosed'))).toBeUndefined();
  });

  describe('npm', () => {
    const workspaceLockfile = JSON.stringify({
      lockfileVersion: 3,
      packages: {
        '': { name: 'monorepo', devDependencies: { vitest: '^1.0.0' } },
        'packages/app': { name: 'app', dependencies: { shared: '*', react: '^18.0.0' } },
        'packages/shared': { name: 'shared', dependencies: { lodash: '^4.0.0' } },
        'packages/other': { name: 'other', dependencies: { express: '^4.0.0' } },
        'node_modules/app': { resolved: 'packages/app', link: true },
        'node_modules/shared': { resolved: 'packages/shared', link: true },
        'node_modules/other': { resolved: 'packages/other', link: true },
        'node_modules/react': { version: '18.2.0', dependencies: { 'loose-envify': '^1.1.0' } },
        'node_modules/loose-envify': { version: '1.4.0' },
        'node_modules/lodash': { version: '4.17.21' },
        'node_modules/express': { version: '4.18.2' },
        'node_modules/vitest': { version: '1.6.0' },
        'packages/app/node_modules/@scope/pkg': {
          version: '2.0.0',
          dependencies: { inner: '^1.0.0' },
        },
        'packages/app/node_modules/@scope/pkg/node_modules/inner': { version: '1.0.0' },
      },
    });

    it('lists the root and every workspace as an importer', () => {
      expect(
        buildGraph('npm', workspaceLockfile).importerPaths.toSorted((first, second) =>
          first.localeCompare(second),
        ),
      ).toEqual(['', 'packages/app', 'packages/other', 'packages/shared']);
    });

    it("resolves a workspace's closure through workspace links, excluding other workspaces", () => {
      const graph = buildGraph('npm', workspaceLockfile);
      const roots = graph.resolveImporterRoots('packages/app', undefined);

      expect(roots.declaredCount).toBe(2);
      expect(roots.development).toEqual([]);
      expect(closureOf(graph, roots.production)).toEqual([
        'lodash@4.17.21',
        'loose-envify@1.4.0',
        'react@18.2.0',
      ]);
    });

    it('splits the root importer into production and development roots', () => {
      const graph = buildGraph('npm', workspaceLockfile);
      const roots = graph.resolveImporterRoots('', undefined);

      expect(roots.production).toEqual([]);
      expect(closureOf(graph, roots.development)).toEqual(['vitest@1.6.0']);
    });

    it('resolves dependencies nested under a scoped package from the nearest node_modules', () => {
      const graph = buildGraph('npm', workspaceLockfile);

      expect(
        closureOf(graph, ['packages/app/node_modules/@scope/pkg']).toSorted((first, second) =>
          first.localeCompare(second),
        ),
      ).toEqual(['@scope/pkg@2.0.0', 'inner@1.0.0']);
    });

    it('falls back to the manifest for a v1 lockfile without importer entries', () => {
      const graph = buildGraph(
        'npm',
        JSON.stringify({
          lockfileVersion: 1,
          dependencies: {
            react: { version: '18.2.0', requires: { 'loose-envify': '^1.1.0' } },
            'loose-envify': { version: '1.4.0' },
            jest: { version: '29.7.0', dev: true },
          },
        }),
      );
      const roots = graph.resolveImporterRoots('', {
        dependencies: { react: '^18.0.0' },
        devDependencies: { jest: '^29.0.0' },
      });

      expect(closureOf(graph, roots.production)).toEqual(['loose-envify@1.4.0', 'react@18.2.0']);
      expect(closureOf(graph, roots.development)).toEqual(['jest@29.7.0']);
    });
  });

  describe('yarn', () => {
    const classicLockfile = [
      '# yarn lockfile v1',
      '',
      'react@^18.0.0:',
      '  version "18.2.0"',
      '  dependencies:',
      '    loose-envify "^1.1.0"',
      '',
      'loose-envify@^1.1.0:',
      '  version "1.4.0"',
      '',
      'jest@^29.0.0:',
      '  version "29.7.0"',
      '',
    ].join('\n');

    it('resolves importer roots from the manifest, since yarn.lock records no importers', () => {
      const graph = buildGraph('yarn', classicLockfile);
      const roots = graph.resolveImporterRoots('', {
        dependencies: { react: '^18.0.0' },
        devDependencies: { jest: '^29.0.0' },
      });

      expect(graph.importerPaths).toEqual(['']);
      expect(closureOf(graph, roots.production)).toEqual(['loose-envify@1.4.0', 'react@18.2.0']);
      expect(closureOf(graph, roots.development)).toEqual(['jest@29.7.0']);
    });

    it('returns no roots without a manifest', () => {
      expect(buildGraph('yarn', classicLockfile).resolveImporterRoots('', undefined)).toEqual({
        production: [],
        development: [],
        declaredCount: 0,
      });
    });
  });

  describe('pnpm', () => {
    const v9Lockfile = [
      "lockfileVersion: '9.0'",
      'importers:',
      '  .:',
      '    devDependencies:',
      '      vitest:',
      '        specifier: ^1.0.0',
      '        version: 1.6.0',
      '  packages/app:',
      '    dependencies:',
      '      react:',
      '        specifier: ^18.0.0',
      '        version: 18.2.0',
      '      shared:',
      '        specifier: workspace:*',
      '        version: link:../shared',
      '  packages/shared:',
      '    dependencies:',
      '      lodash:',
      '        specifier: ^4.0.0',
      '        version: 4.17.21',
      'packages:',
      '  react@18.2.0: {}',
      '  loose-envify@1.4.0: {}',
      '  lodash@4.17.21: {}',
      '  vitest@1.6.0: {}',
      'snapshots:',
      '  react@18.2.0:',
      '    dependencies:',
      '      loose-envify: 1.4.0',
      '  loose-envify@1.4.0: {}',
      '  lodash@4.17.21: {}',
      '  vitest@1.6.0: {}',
      '',
    ].join('\n');

    it('lists every importer, with the root as an empty path', () => {
      expect(
        buildGraph('pnpm', v9Lockfile).importerPaths.toSorted((first, second) =>
          first.localeCompare(second),
        ),
      ).toEqual(['', 'packages/app', 'packages/shared']);
    });

    it("follows link: dependencies into the linked workspace's production closure", () => {
      const graph = buildGraph('pnpm', v9Lockfile);
      const roots = graph.resolveImporterRoots('packages/app', undefined);

      expect(closureOf(graph, roots.production)).toEqual([
        'lodash@4.17.21',
        'loose-envify@1.4.0',
        'react@18.2.0',
      ]);
    });

    it('splits the root importer into production and development roots', () => {
      const graph = buildGraph('pnpm', v9Lockfile);
      const roots = graph.resolveImporterRoots('', undefined);

      expect(roots.production).toEqual([]);
      expect(closureOf(graph, roots.development)).toEqual(['vitest@1.6.0']);
    });

    it('reads the root importer from the top level of a single-project v5 lockfile', () => {
      const graph = buildGraph(
        'pnpm',
        [
          'lockfileVersion: 5.4',
          'dependencies:',
          '  react: 18.2.0',
          'devDependencies:',
          '  jest: 29.7.0',
          'packages:',
          '  /react/18.2.0:',
          '    dependencies:',
          '      loose-envify: 1.4.0',
          '  /loose-envify/1.4.0: {}',
          '  /jest/29.7.0: {}',
          '',
        ].join('\n'),
      );
      const roots = graph.resolveImporterRoots('', undefined);

      expect(closureOf(graph, roots.production)).toEqual(['loose-envify@1.4.0', 'react@18.2.0']);
      expect(closureOf(graph, roots.development)).toEqual(['jest@29.7.0']);
      expect(graph.resolveRoot('react', '^18.0.0')).toBe('/react/18.2.0');
    });
  });
});

describe('parsePnpmKey', () => {
  it('parses v5, v6 and v9 keys, including peer suffixes', () => {
    expect(parsePnpmKey('/react/18.2.0')).toEqual({ name: 'react', version: '18.2.0' });
    expect(parsePnpmKey('/@scope/pkg@1.0.0')).toEqual({ name: '@scope/pkg', version: '1.0.0' });
    expect(parsePnpmKey('react-dom@18.2.0(react@18.2.0)')).toEqual({
      name: 'react-dom',
      version: '18.2.0',
    });
    expect(parsePnpmKey('/react-dom/18.2.0_react@18.2.0')).toEqual({
      name: 'react-dom',
      version: '18.2.0',
    });
    expect(parsePnpmKey('/@scope/pkg/1.0.0_@types+react@18.0.0')).toEqual({
      name: '@scope/pkg',
      version: '1.0.0',
    });
    expect(parsePnpmKey('/lodash_fork@1.0.0')).toEqual({ name: 'lodash_fork', version: '1.0.0' });
  });
});

describe('buildLockfileGraph edge cases', () => {
  it('follows required npm peer dependencies but not optional ones', () => {
    const graph = buildGraph(
      'npm',
      JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { dependencies: { 'react-dom': '^18.0.0' } },
          'node_modules/react-dom': {
            version: '18.2.0',
            peerDependencies: { react: '^18.0.0', 'optional-peer': '*' },
            peerDependenciesMeta: { 'optional-peer': { optional: true } },
          },
          'node_modules/react': { version: '18.2.0' },
          'node_modules/optional-peer': { version: '1.0.0' },
        },
      }),
    );

    expect(closureOf(graph, graph.resolveImporterRoots('', undefined).production)).toEqual([
      'react-dom@18.2.0',
      'react@18.2.0',
    ]);
  });

  it('picks the exact peer variant of a pnpm v6 key with a leading slash', () => {
    const graph = buildGraph(
      'pnpm',
      [
        "lockfileVersion: '6.0'",
        'importers:',
        '  packages/legacy:',
        '    dependencies:',
        '      plugin:',
        '        specifier: ^1.0.0',
        '        version: 1.0.0(react@17.0.2)',
        '  packages/modern:',
        '    dependencies:',
        '      plugin:',
        '        specifier: ^1.0.0',
        '        version: 1.0.0(react@18.2.0)',
        'packages:',
        '  /plugin@1.0.0(react@17.0.2):',
        '    dependencies:',
        '      react: 17.0.2',
        '  /plugin@1.0.0(react@18.2.0):',
        '    dependencies:',
        '      react: 18.2.0',
        '  /react@17.0.2: {}',
        '  /react@18.2.0: {}',
        '',
      ].join('\n'),
    );

    expect(
      closureOf(graph, graph.resolveImporterRoots('packages/legacy', undefined).production),
    ).toEqual(['plugin@1.0.0', 'react@17.0.2']);
  });

  it('reports the manifest dependencies of an importer missing from a stale pnpm lockfile as unresolved', () => {
    const graph = buildGraph(
      'pnpm',
      ["lockfileVersion: '9.0'", 'importers:', '  .: {}', ''].join('\n'),
    );

    expect(
      graph.resolveImporterRoots('packages/new', { dependencies: { react: '^18.0.0' } }),
    ).toEqual({ production: [], development: [], declaredCount: 1 });
  });

  it('marks only yarn as not enumerating every importer', () => {
    expect(buildGraph('yarn', '').areImportersComplete).toBe(false);
    expect(buildGraph('npm', '{}').areImportersComplete).toBe(true);
    expect(buildGraph('pnpm', "lockfileVersion: '9.0'").areImportersComplete).toBe(true);
  });
});
