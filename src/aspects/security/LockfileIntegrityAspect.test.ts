import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { LockfileIntegrityAspect } from './LockfileIntegrityAspect';
import { type AuditContext } from '../../types';

describe('LockfileIntegrityAspect', () => {
  const aspect = new LockfileIntegrityAspect();

  const mockContext = (
    fileContentMap: Record<string, string>,
    overrides: Partial<AuditContext> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files: Object.keys(fileContentMap),
      isPullRequestMode: false,
      readFile: async (filePath: string): Promise<string> => {
        const content = fileContentMap[filePath];
        if (content === undefined) throw new Error(`File not found: ${filePath}`);
        return content;
      },
      fileExists: async (filePath: string): Promise<boolean> =>
        fileContentMap[filePath] !== undefined,
      getChangedFiles: async (): Promise<ReadonlyArray<string>> => [],
      ...overrides,
    }) as unknown as AuditContext;

  const packageJson = (
    dependencies: Record<string, string>,
    devDependencies: Record<string, string> = {},
  ): string => JSON.stringify({ dependencies, devDependencies });

  const npmLockfile = (
    dependencies: Record<string, string>,
    devDependencies: Record<string, string> = {},
  ): string =>
    JSON.stringify({
      lockfileVersion: 3,
      packages: { '': { dependencies, devDependencies } },
    });

  it('should give a perfect score when the lockfile is in sync and ranges are pinned', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0' }, { vitest: '~1.0.0' }),
      'package-lock.json': npmLockfile({ react: '^18.2.0' }, { vitest: '~1.0.0' }),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should flag a missing lockfile', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0' }),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(40);
    expect(result.issues[0]?.severity).toBe('high');
    expect(result.issues[0]?.message).toBe('Missing lockfile');
  });

  it('should flag an out-of-sync npm lockfile', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', lodash: '^4.17.21' }),
      'package-lock.json': npmLockfile({ react: '^18.2.0' }),
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.message).toContain('out of sync');
    expect(result.issues[0]?.details).toContain('lodash');
  });

  it('should flag a range change that was not installed', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.3.0' }),
      'package-lock.json': npmLockfile({ react: '^18.2.0' }),
    });

    const result = await aspect.run(context);
    expect(result.issues[0]?.message).toContain('out of sync');
  });

  it('should check presence only for npm lockfile v1', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', lodash: '^4.17.21' }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 1,
        dependencies: { react: { version: '18.2.0' } },
      }),
    });

    const result = await aspect.run(context);
    expect(result.issues[0]?.details).toContain('lodash');
    expect(result.issues[0]?.details).not.toContain('react');
  });

  it('should flag loose ranges in production dependencies', async () => {
    const context = mockContext({
      'package.json': packageJson(
        { react: 'latest', lodash: '*', chalk: '>=4.0.0' },
        { vitest: 'latest' },
      ),
      'package-lock.json': npmLockfile(
        { react: 'latest', lodash: '*', chalk: '>=4.0.0' },
        { vitest: 'latest' },
      ),
    });

    const result = await aspect.run(context);
    const looseIssues = result.issues.filter((issue) => issue.message.includes('loose'));
    expect(looseIssues).toHaveLength(3);
    expect(looseIssues.every((issue) => issue.severity === 'medium')).toBe(true);
    // devDependencies should not be flagged
    expect(result.issues.some((issue) => issue.message.includes('vitest'))).toBe(false);
  });

  it('should not flag caret/tilde ranges or non-registry specifiers', async () => {
    const dependencies = {
      react: '^18.2.0',
      lodash: '~4.17.21',
      internal: 'workspace:*',
      local: 'file:../local',
    };
    const context = mockContext({
      'package.json': packageJson(dependencies),
      'package-lock.json': npmLockfile(dependencies),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should verify yarn lockfile sync via descriptors', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', lodash: '^4.17.21' }),
      'yarn.lock': ['react@^18.2.0:', '  version "18.2.0"', ''].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues[0]?.message).toContain('out of sync');
    expect(result.issues[0]?.details).toContain('lodash');
    expect(result.issues[0]?.details).not.toContain('react');
  });

  it('should not treat a scoped package descriptor as a match for the plain package (yarn)', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0' }),
      'yarn.lock': ['"@types/react@^18.2.0":', '  version "18.2.0"', ''].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues[0]?.message).toContain('out of sync');
    expect(result.issues[0]?.details).toContain('react');
  });

  it('should match comma-grouped yarn descriptors', async () => {
    const context = mockContext({
      'package.json': packageJson({ lodash: '^4.17.21' }),
      'yarn.lock': ['lodash@^4.17.20, lodash@^4.17.21:', '  version "4.17.21"', ''].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should verify pnpm lockfile sync via specifiers', async () => {
    const context = mockContext({
      'package.json': packageJson({ react: '^18.2.0', lodash: '^4.17.21' }),
      'pnpm-lock.yaml': [
        'importers:',
        '  .:',
        '    dependencies:',
        '      react:',
        '        specifier: ^18.2.0',
        '        version: 18.2.0',
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.issues[0]?.message).toContain('out of sync');
    expect(result.issues[0]?.details).toContain('lodash');
  });

  it('should sync-check a workspace against the monorepo root npm lockfile', async () => {
    const monorepoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lockfile-aspect-'));
    try {
      const projectRoot = path.join(monorepoRoot, 'packages', 'app');
      await fs.mkdir(projectRoot, { recursive: true });
      await fs.writeFile(
        path.join(monorepoRoot, 'package-lock.json'),
        JSON.stringify({
          lockfileVersion: 3,
          packages: {
            '': {},
            'packages/app': { dependencies: { react: '^18.2.0' } },
          },
        }),
      );

      const context = mockContext(
        { 'package.json': packageJson({ react: '^18.2.0', lodash: '^4.17.21' }) },
        { projectRoot, monorepoRoot },
      );

      const result = await aspect.run(context);
      expect(result.issues[0]?.message).toContain('out of sync');
      expect(result.issues[0]?.details).toContain('lodash');
      expect(result.issues[0]?.details).not.toContain('react');
      // filePath must resolve against projectRoot (not the bare lockfile name), so
      // diff-aware PR-mode classification can match it to the changed monorepo-root file.
      expect(result.issues[0]?.filePath).toBe('../../package-lock.json');
    } finally {
      await fs.rm(monorepoRoot, { recursive: true, force: true });
    }
  });

  it('should not claim the lockfile is in sync when the sync check was skipped', async () => {
    const monorepoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'lockfile-aspect-'));
    try {
      const projectRoot = path.join(monorepoRoot, 'packages', 'app');
      await fs.mkdir(projectRoot, { recursive: true });
      await fs.writeFile(
        path.join(monorepoRoot, 'package-lock.json'),
        JSON.stringify({ lockfileVersion: 3, packages: { '': {} } }),
      );

      const context = mockContext(
        { 'package.json': packageJson({ react: '^18.2.0' }) },
        { projectRoot, monorepoRoot },
      );

      const result = await aspect.run(context);
      expect(result.issues).toHaveLength(0);
      expect(result.summary).not.toContain('in sync');
      expect(result.details).toContain('Sync check skipped');
    } finally {
      await fs.rm(monorepoRoot, { recursive: true, force: true });
    }
  });

  it('should skip the check in PR mode when no dependency files changed', async () => {
    const context = mockContext(
      { 'package.json': packageJson({ react: 'latest' }) },
      {
        isPullRequestMode: true,
        getChangedFiles: async (): Promise<ReadonlyArray<string>> => ['src/index.ts'],
      },
    );

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('No dependency changes');
  });

  it('should run the check in PR mode when package.json changed', async () => {
    const context = mockContext(
      { 'package.json': packageJson({ react: 'latest' }) },
      {
        isPullRequestMode: true,
        getChangedFiles: async (): Promise<ReadonlyArray<string>> => ['package.json'],
      },
    );

    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('loose'))).toBe(true);
  });

  it('should report a critical issue when package.json is missing', async () => {
    const context = mockContext({});

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.severity).toBe('critical');
  });
});
