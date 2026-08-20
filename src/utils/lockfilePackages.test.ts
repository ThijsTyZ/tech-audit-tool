import { describe, expect, it } from 'vitest';

import { extractLockfilePackages } from './lockfilePackages';
import { type LockfileInfo, type LockfileType } from './lockfiles';

describe('extractLockfilePackages', () => {
  const lockfileOf = (type: LockfileType, content: string): LockfileInfo => ({
    type,
    fileName: 'lockfile',
    content,
    isInMonorepoRoot: false,
    projectRelativePath: '',
    filePathFromProjectRoot: 'lockfile',
  });

  it('extracts name, version, license and dev scope from an npm v3 lockfile', () => {
    const packages = extractLockfilePackages(
      lockfileOf(
        'npm',
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            '': { name: 'root', version: '1.0.0' },
            'node_modules/react': { version: '18.2.0', license: 'MIT' },
            'node_modules/vitest': { version: '1.0.0', license: 'MIT', dev: true },
          },
        }),
      ),
    );

    expect(packages).toEqual([
      { name: 'react', version: '18.2.0', license: 'MIT', isDevelopmentOnly: false },
      { name: 'vitest', version: '1.0.0', license: 'MIT', isDevelopmentOnly: true },
    ]);
  });

  it('uses the innermost name for nested npm installs and skips workspace links', () => {
    const packages = extractLockfilePackages(
      lockfileOf(
        'npm',
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            'node_modules/a': { version: '1.0.0' },
            'node_modules/a/node_modules/b': { version: '2.0.0' },
            'node_modules/my-workspace': { resolved: 'packages/app', link: true },
          },
        }),
      ),
    );

    expect(packages.map((entry) => `${entry.name}@${entry.version}`)).toEqual([
      'a@1.0.0',
      'b@2.0.0',
    ]);
  });

  it('falls back to the nested dependency tree of an npm v1 lockfile', () => {
    const packages = extractLockfilePackages(
      lockfileOf(
        'npm',
        JSON.stringify({
          lockfileVersion: 1,
          dependencies: {
            react: { version: '18.2.0', dependencies: { 'loose-envify': { version: '1.4.0' } } },
            vitest: { version: '1.0.0', dev: true },
          },
        }),
      ),
    );

    expect(packages.map((entry) => `${entry.name}@${entry.version}`)).toEqual([
      'loose-envify@1.4.0',
      'react@18.2.0',
      'vitest@1.0.0',
    ]);
  });

  it('parses yarn classic and yarn berry blocks, including scoped names', () => {
    const classic = extractLockfilePackages(
      lockfileOf(
        'yarn',
        [
          '# yarn lockfile v1',
          '',
          '"@babel/core@^7.0.0", "@babel/core@^7.1.0":',
          '  version "7.1.2"',
          '  resolved "https://registry.yarnpkg.com/@babel/core/-/core-7.1.2.tgz"',
          '',
          'react@^18.2.0:',
          '  version "18.2.0"',
          '',
        ].join('\n'),
      ),
    );

    expect(classic.map((entry) => `${entry.name}@${entry.version}`)).toEqual([
      '@babel/core@7.1.2',
      'react@18.2.0',
    ]);

    const berry = extractLockfilePackages(
      lockfileOf(
        'yarn',
        [
          '__metadata:',
          '  version: 6',
          '',
          '"react@npm:^18.2.0":',
          '  version: 18.2.0',
          '  resolution: "react@npm:18.2.0"',
          '',
        ].join('\n'),
      ),
    );

    expect(berry.map((entry) => `${entry.name}@${entry.version}`)).toEqual(['react@18.2.0']);
  });

  it('parses pnpm keys across lockfile versions and strips peer suffixes', () => {
    const packages = extractLockfilePackages(
      lockfileOf(
        'pnpm',
        [
          "lockfileVersion: '6.0'",
          'packages:',
          '  /react@18.2.0:',
          '    resolution: {integrity: sha512-aaa}',
          '  /@babel/core/7.1.2:',
          '    resolution: {integrity: sha512-bbb}',
          '  /@testing-library/react@14.0.0(react@18.2.0):',
          '    dev: true',
          '',
        ].join('\n'),
      ),
    );

    expect(packages).toEqual([
      { name: '@babel/core', version: '7.1.2', license: undefined, isDevelopmentOnly: false },
      {
        name: '@testing-library/react',
        version: '14.0.0',
        license: undefined,
        isDevelopmentOnly: true,
      },
      { name: 'react', version: '18.2.0', license: undefined, isDevelopmentOnly: false },
    ]);
  });

  it('deduplicates by name@version and keeps production scope over dev scope', () => {
    const packages = extractLockfilePackages(
      lockfileOf(
        'npm',
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            'node_modules/react': { version: '18.2.0', dev: true },
            'node_modules/a/node_modules/react': { version: '18.2.0', license: 'MIT' },
          },
        }),
      ),
    );

    expect(packages).toEqual([
      { name: 'react', version: '18.2.0', license: 'MIT', isDevelopmentOnly: false },
    ]);
  });

  it('returns an empty list for malformed lockfile content', () => {
    expect(extractLockfilePackages(lockfileOf('npm', 'not json'))).toEqual([]);
    expect(extractLockfilePackages(lockfileOf('pnpm', 'packages: [1, 2]'))).toEqual([]);
  });
});
