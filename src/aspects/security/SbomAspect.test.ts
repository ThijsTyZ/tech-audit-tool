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
});
