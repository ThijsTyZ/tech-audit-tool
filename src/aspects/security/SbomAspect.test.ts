import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { defaultSbomFileName, SbomAspect } from './SbomAspect';
import { type AuditConfig, type AuditContext } from '../../types';

describe('SbomAspect', () => {
  const aspect = new SbomAspect();
  const temporaryDirectories: Array<string> = [];

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  const createProject = async (files: Record<string, string>): Promise<string> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sbom-aspect-'));
    temporaryDirectories.push(projectRoot);
    for (const [relativePath, content] of Object.entries(files)) {
      const absolutePath = path.join(projectRoot, relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, content);
    }
    return projectRoot;
  };

  const contextFor = (
    projectRoot: string,
    overrides: Partial<AuditContext> = {},
    config: AuditConfig = {},
  ): AuditContext =>
    ({
      projectRoot,
      files: [],
      config,
      isPullRequestMode: false,
      readFile: async (filePath: string): Promise<string> =>
        fs.readFile(path.join(projectRoot, filePath), 'utf8'),
      fileExists: async (filePath: string): Promise<boolean> => {
        try {
          await fs.access(path.join(projectRoot, filePath));
          return true;
        } catch {
          return false;
        }
      },
      getChangedFiles: async (): Promise<ReadonlyArray<string>> => [],
      getDiff: async (): Promise<string> => '',
      ...overrides,
    }) as unknown as AuditContext;

  const readSbom = async (projectRoot: string): Promise<Record<string, unknown>> => {
    const content = await fs.readFile(path.join(projectRoot, defaultSbomFileName));
    return JSON.parse(content.toString()) as Record<string, unknown>;
  };

  const licensedLockfile = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { name: 'fixture', version: '1.0.0' },
      'node_modules/react': { version: '18.2.0', license: 'MIT' },
      'node_modules/@babel/core': { version: '7.1.2', license: 'MIT', dev: true },
    },
  });

  it('emits a valid CycloneDX SBOM for a project with a lockfile', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', version: '2.1.0' }),
      'package-lock.json': licensedLockfile,
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.score).toBe(100);
    expect(result.issues).toEqual([]);

    const sbom = await readSbom(projectRoot);
    expect(sbom['bomFormat']).toBe('CycloneDX');
    expect(sbom['specVersion']).toBe('1.5');
    expect(sbom['serialNumber']).toMatch(/^urn:uuid:[\da-f-]{36}$/);
    expect(sbom['components']).toEqual([
      {
        type: 'library',
        'bom-ref': 'pkg:npm/%40babel/core@7.1.2',
        name: '@babel/core',
        version: '7.1.2',
        purl: 'pkg:npm/%40babel/core@7.1.2',
        scope: 'optional',
        licenses: [{ license: { name: 'MIT' } }],
      },
      {
        type: 'library',
        'bom-ref': 'pkg:npm/react@18.2.0',
        name: 'react',
        version: '18.2.0',
        purl: 'pkg:npm/react@18.2.0',
        scope: 'required',
        licenses: [{ license: { name: 'MIT' } }],
      },
    ]);
  });

  it('flags components without a license and lowers the score', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          'node_modules/react': { version: '18.2.0', license: 'MIT' },
          'node_modules/mystery-lib': { version: '0.0.1' },
        },
      }),
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.severity).toBe('low');
    expect(result.issues[0]?.message).toContain('mystery-lib');
  });

  it('does not penalize a lockfile format that records no licenses at all', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
      'pnpm-lock.yaml': [
        "lockfileVersion: '6.0'",
        'packages:',
        '  /react@18.2.0:',
        '    dev: false',
        '',
      ].join('\n'),
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.score).toBe(100);
    expect(result.issues[0]?.severity).toBe('info');
    expect(result.issues[0]?.message).toContain('No license metadata available');
  });

  it('reads licenses from node_modules when the lockfile does not record them', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
      'yarn.lock': ['# yarn lockfile v1', '', 'react@^18.2.0:', '  version "18.2.0"', ''].join(
        '\n',
      ),
      'node_modules/react/package.json': JSON.stringify({
        name: 'react',
        version: '18.2.0',
        license: 'MIT',
      }),
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.score).toBe(100);
    const sbom = await readSbom(projectRoot);
    expect(sbom['components']).toEqual([
      {
        type: 'library',
        'bom-ref': 'pkg:npm/react@18.2.0',
        name: 'react',
        version: '18.2.0',
        purl: 'pkg:npm/react@18.2.0',
        // yarn.lock records no dev/production split, so no scope is asserted.
        licenses: [{ license: { name: 'MIT' } }],
      },
    ]);
  });

  it('does not attach a license from a different installed version of the same package', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
      'yarn.lock': ['react@^17.0.0:', '  version "17.0.2"', ''].join('\n'),
      'node_modules/react/package.json': JSON.stringify({
        name: 'react',
        version: '18.2.0',
        license: 'MIT',
      }),
    });

    await aspect.run(contextFor(projectRoot));

    const sbom = await readSbom(projectRoot);
    expect(sbom['components']).toEqual([
      expect.not.objectContaining({ licenses: expect.anything() as unknown }),
    ]);
  });

  it('reports a high issue when the lockfile cannot be parsed', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
      'package-lock.json': '{ not valid json',
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.issues[0]?.severity).toBe('high');
    expect(result.issues[0]?.message).toContain('Could not parse');
    await expect(fs.access(path.join(projectRoot, defaultSbomFileName))).rejects.toThrow();
  });

  it('reports a high issue when there is no lockfile to build an SBOM from', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', dependencies: { react: '^18.2.0' } }),
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.score).toBeLessThan(50);
    expect(result.issues[0]?.severity).toBe('high');
    expect(result.issues[0]?.message).toContain('No lockfile');
  });

  it('analyzes without writing a file when SBOM output is disabled', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
      'package-lock.json': licensedLockfile,
    });

    const result = await aspect.run(contextFor(projectRoot, {}, { sbom: { enabled: false } }));

    expect(result.issues[0]?.message).toContain('SBOM output is disabled');
    await expect(fs.access(path.join(projectRoot, defaultSbomFileName))).rejects.toThrow();
  });

  it('writes the SBOM to the configured path', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
      'package-lock.json': licensedLockfile,
    });

    await aspect.run(contextFor(projectRoot, {}, { sbom: { path: 'reports/sbom.json' } }));

    const written = await fs.readFile(path.join(projectRoot, 'reports/sbom.json'));
    const parsed = JSON.parse(written.toString()) as { bomFormat: string };
    expect(parsed.bomFormat).toBe('CycloneDX');
  });

  it('skips generation in PR mode when no dependency files changed', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'fixture', version: '1.0.0' }),
      'package-lock.json': licensedLockfile,
    });

    const result = await aspect.run(
      contextFor(projectRoot, {
        isPullRequestMode: true,
        getChangedFiles: async (): Promise<ReadonlyArray<string>> => ['src/index.ts'],
      }),
    );

    expect(result.score).toBe(100);
    expect(result.summary).toContain('No dependency changes');
    await expect(fs.access(path.join(projectRoot, defaultSbomFileName))).rejects.toThrow();
  });

  it('reports a critical issue when package.json is missing', async () => {
    const projectRoot = await createProject({});

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.score).toBe(0);
    expect(result.issues[0]?.severity).toBe('critical');
  });

  const componentScopes = async (projectRoot: string): Promise<Record<string, unknown>> => {
    const sbom = await readSbom(projectRoot);
    const components = sbom['components'] as ReadonlyArray<{
      readonly name: string;
      readonly version: string;
      readonly scope?: string;
    }>;
    return Object.fromEntries(
      components.map((component) => [`${component.name}@${component.version}`, component.scope]),
    );
  };

  it('derives the CycloneDX scope for a yarn lockfile from production reachability', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({
        name: 'fixture',
        version: '1.0.0',
        dependencies: { react: '^18.0.0' },
        devDependencies: { jest: '^29.0.0' },
      }),
      'yarn.lock': [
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
        '  dependencies:',
        '    loose-envify "^1.1.0"',
        '',
      ].join('\n'),
    });

    await aspect.run(contextFor(projectRoot));

    expect(await componentScopes(projectRoot)).toEqual({
      'jest@29.7.0': 'optional',
      // Also a dev-tool dependency, but reachable from a production root.
      'loose-envify@1.4.0': 'required',
      'react@18.2.0': 'required',
    });
  });

  const pnpmV9WorkspaceLockfile = [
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
    '    devDependencies:',
    '      jest:',
    '        specifier: ^29.0.0',
    '        version: 29.7.0',
    '  packages/other:',
    '    dependencies:',
    '      express:',
    '        specifier: ^4.0.0',
    '        version: 4.18.2',
    'packages:',
    '  react@18.2.0: {}',
    '  loose-envify@1.4.0: {}',
    '  jest@29.7.0: {}',
    '  express@4.18.2: {}',
    '  vitest@1.6.0: {}',
    'snapshots:',
    '  react@18.2.0:',
    '    dependencies:',
    '      loose-envify: 1.4.0',
    '  loose-envify@1.4.0: {}',
    '  jest@29.7.0: {}',
    '  express@4.18.2: {}',
    '  vitest@1.6.0: {}',
    '',
  ].join('\n');

  it('derives the CycloneDX scope for a pnpm v9 lockfile across all importers', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({ name: 'monorepo', version: '1.0.0' }),
      'pnpm-lock.yaml': pnpmV9WorkspaceLockfile,
    });

    await aspect.run(contextFor(projectRoot));

    expect(await componentScopes(projectRoot)).toEqual({
      'express@4.18.2': 'required',
      'jest@29.7.0': 'optional',
      'loose-envify@1.4.0': 'required',
      'react@18.2.0': 'required',
      'vitest@1.6.0': 'optional',
    });
  });

  it("scopes a workspace SBOM to that workspace's dependency closure (pnpm v9)", async () => {
    const monorepoRoot = await createProject({
      'package.json': JSON.stringify({ name: 'monorepo', version: '1.0.0' }),
      'pnpm-lock.yaml': pnpmV9WorkspaceLockfile,
      'packages/app/package.json': JSON.stringify({ name: 'app', version: '1.0.0' }),
    });
    const projectRoot = path.join(monorepoRoot, 'packages/app');

    const result = await aspect.run(contextFor(projectRoot, { monorepoRoot }));

    expect(await componentScopes(projectRoot)).toEqual({
      'jest@29.7.0': 'optional',
      'loose-envify@1.4.0': 'required',
      'react@18.2.0': 'required',
    });
    expect(result.issues.map((issue) => issue.message)).not.toContainEqual(
      expect.stringContaining('inventories every workspace'),
    );
    expect(result.details).toContain("workspace 'packages/app'");
  });

  it("scopes a workspace SBOM to that workspace's dependency closure (npm)", async () => {
    const monorepoRoot = await createProject({
      'package.json': JSON.stringify({ name: 'monorepo', version: '1.0.0' }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: 'monorepo', workspaces: ['packages/*'] },
          'packages/app': { name: 'app', dependencies: { shared: '*' } },
          'packages/shared': { name: 'shared', dependencies: { lodash: '^4.0.0' } },
          'packages/other': { name: 'other', dependencies: { express: '^4.0.0' } },
          'node_modules/app': { resolved: 'packages/app', link: true },
          'node_modules/shared': { resolved: 'packages/shared', link: true },
          'node_modules/other': { resolved: 'packages/other', link: true },
          'node_modules/lodash': { version: '4.17.21', license: 'MIT' },
          'node_modules/express': { version: '4.18.2', license: 'MIT' },
        },
      }),
      'packages/app/package.json': JSON.stringify({ name: 'app', version: '1.0.0' }),
    });
    const projectRoot = path.join(monorepoRoot, 'packages/app');

    await aspect.run(contextFor(projectRoot, { monorepoRoot }));

    expect(await componentScopes(projectRoot)).toEqual({ 'lodash@4.17.21': 'required' });
  });

  it('keeps the whole-monorepo inventory when the workspace roots cannot be resolved', async () => {
    const monorepoRoot = await createProject({
      'package.json': JSON.stringify({ name: 'monorepo', version: '1.0.0' }),
      'yarn.lock': ['# yarn lockfile v1', '', 'lodash@^4.0.0:', '  version "4.17.21"', ''].join(
        '\n',
      ),
      'packages/app/package.json': JSON.stringify({
        name: 'app',
        version: '1.0.0',
        dependencies: { 'not-in-lockfile': '^1.0.0' },
      }),
    });
    const projectRoot = path.join(monorepoRoot, 'packages/app');

    const result = await aspect.run(contextFor(projectRoot, { monorepoRoot }));

    expect(await componentScopes(projectRoot)).toEqual({ 'lodash@4.17.21': undefined });
    expect(result.issues.map((issue) => issue.message)).toContainEqual(
      expect.stringContaining('inventories every workspace'),
    );
  });

  it('keeps the npm peer dependencies of a workspace in its scoped SBOM', async () => {
    const monorepoRoot = await createProject({
      'package.json': JSON.stringify({ name: 'monorepo', version: '1.0.0' }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: 'monorepo', workspaces: ['packages/*'] },
          'packages/app': { name: 'app', dependencies: { 'react-dom': '^18.0.0' } },
          'node_modules/app': { resolved: 'packages/app', link: true },
          'node_modules/react-dom': {
            version: '18.2.0',
            license: 'MIT',
            peerDependencies: { react: '^18.0.0' },
          },
          'node_modules/react': { version: '18.2.0', license: 'MIT' },
        },
      }),
      'packages/app/package.json': JSON.stringify({ name: 'app', version: '1.0.0' }),
    });
    const projectRoot = path.join(monorepoRoot, 'packages/app');

    await aspect.run(contextFor(projectRoot, { monorepoRoot }));

    expect(await componentScopes(projectRoot)).toEqual({
      'react-dom@18.2.0': 'required',
      'react@18.2.0': 'required',
    });
  });

  it('does not scope a yarn Classic workspace whose workspace links are absent from yarn.lock', async () => {
    const monorepoRoot = await createProject({
      'package.json': JSON.stringify({ name: 'monorepo', version: '1.0.0' }),
      'yarn.lock': [
        '# yarn lockfile v1',
        '',
        'react@^18.0.0:',
        '  version "18.2.0"',
        '',
        'lodash@^4.0.0:',
        '  version "4.17.21"',
        '',
      ].join('\n'),
      'packages/app/package.json': JSON.stringify({
        name: 'app',
        version: '1.0.0',
        dependencies: { react: '^18.0.0', shared: '1.0.0' },
      }),
    });
    const projectRoot = path.join(monorepoRoot, 'packages/app');

    const result = await aspect.run(contextFor(projectRoot, { monorepoRoot }));

    // `shared` (and so its `lodash` dependency) cannot be followed, so nothing is dropped.
    expect(Object.keys(await componentScopes(projectRoot))).toEqual([
      'lodash@4.17.21',
      'react@18.2.0',
    ]);
    expect(result.issues.map((issue) => issue.message)).toContainEqual(
      expect.stringContaining('inventories every workspace'),
    );
  });

  it('leaves the scope unknown for a yarn monorepo root whose workspaces it cannot walk', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({
        name: 'monorepo',
        version: '1.0.0',
        workspaces: ['packages/*'],
        devDependencies: { react: '^18.0.0' },
      }),
      'yarn.lock': ['# yarn lockfile v1', '', 'react@^18.0.0:', '  version "18.2.0"', ''].join(
        '\n',
      ),
    });

    await aspect.run(contextFor(projectRoot));

    expect(await componentScopes(projectRoot)).toEqual({ 'react@18.2.0': undefined });
  });
});
