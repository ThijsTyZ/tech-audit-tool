import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DependencyHygieneAspect } from './DependencyHygieneAspect';
import { type AuditContext } from '../../types';

describe('DependencyHygieneAspect', () => {
  const aspect = new DependencyHygieneAspect();
  const temporaryDirectories: Array<string> = [];

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  const createProject = async (files: Record<string, string>): Promise<string> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dependency-hygiene-'));
    temporaryDirectories.push(projectRoot);
    for (const [relativePath, content] of Object.entries(files)) {
      const absolutePath = path.join(projectRoot, relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, content);
    }
    return projectRoot;
  };

  const contextFor = (projectRoot: string, overrides: Partial<AuditContext> = {}): AuditContext =>
    ({
      projectRoot,
      files: [],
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
      ...overrides,
    }) as unknown as AuditContext;

  const packageJson = (
    dependencies: Record<string, string>,
    devDependencies: Record<string, string> = {},
  ): string => JSON.stringify({ name: 'fixture', dependencies, devDependencies }, undefined, 2);

  it('should flag an unused production dependency', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({ react: '^18.2.0', lodash: '^4.17.21' }),
      'src/index.ts': "import React from 'react';\nexport const element = React.version;\n",
    });

    const result = await aspect.run(contextFor(projectRoot));

    const unusedIssues = result.issues.filter((issue) => issue.message.includes('Unused'));
    expect(unusedIssues).toHaveLength(1);
    expect(unusedIssues[0]?.message).toContain('lodash');
    expect(unusedIssues[0]?.severity).toBe('medium');
    expect(unusedIssues[0]?.filePath).toBe('package.json');
    expect(unusedIssues[0]?.line).toBeGreaterThan(0);
    expect(result.score).toBeLessThan(100);
  });

  it('should flag an unused devDependency with low severity', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({}, { lodash: '^4.17.21' }),
      'src/index.ts': 'export const nothing = 0;\n',
    });

    const result = await aspect.run(contextFor(projectRoot));

    const unusedIssues = result.issues.filter((issue) => issue.message.includes('Unused'));
    expect(unusedIssues).toHaveLength(1);
    expect(unusedIssues[0]?.message).toContain("devDependency 'lodash'");
    expect(unusedIssues[0]?.severity).toBe('low');
  });

  it('should treat packages run by a script as used, also without node_modules', async () => {
    const projectRoot = await createProject({
      'package.json': JSON.stringify({
        name: 'fixture',
        scripts: { build: 'tsc -p .', e2e: 'playwright test', check: 'biome check && echo done' },
        devDependencies: {
          typescript: '^5.7.0',
          '@playwright/test': '^1.50.0',
          '@biomejs/biome': '^1.9.0',
          nodemon: '^3.1.0',
        },
      }),
      'src/index.ts': 'export const nothing = 0;\n',
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.issues.map((issue) => issue.message)).toEqual(["Unused devDependency 'nodemon'"]);
  });

  it('should treat typescript as used when the project has a tsconfig.json', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({}, { typescript: '^5.7.0' }),
      'tsconfig.json': '{ "compilerOptions": { "strict": true } }',
      'src/index.ts': 'export const nothing = 0;\n',
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.issues).toEqual([]);
  });

  it('should pass when all dependencies are imported', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({ react: '^18.2.0' }, { lodash: '^4.17.21' }),
      'src/index.ts': "import React from 'react';\nexport const element = React.version;\n",
      'src/index.test.ts': "import { chunk } from 'lodash';\nexport const parts = chunk([1], 1);\n",
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('No unused dependencies');
  });

  it('should flag duplicate versions in an npm lockfile and skip workspace links', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({}),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': {},
          'node_modules/tiny-lib': { version: '1.0.0' },
          'node_modules/other-lib': { version: '3.0.0' },
          'node_modules/other-lib/node_modules/tiny-lib': { version: '2.0.0' },
          'node_modules/my-workspace': { link: true, resolved: 'packages/app' },
          'packages/app': { version: '0.0.1' },
        },
      }),
    });

    const result = await aspect.run(contextFor(projectRoot));

    const duplicateIssues = result.issues.filter((issue) => issue.message.includes('versions'));
    expect(duplicateIssues).toHaveLength(1);
    expect(duplicateIssues[0]?.message).toContain("'tiny-lib' is resolved to 2 different versions");
    expect(duplicateIssues[0]?.details).toContain('1.0.0, 2.0.0');
    expect(duplicateIssues[0]?.severity).toBe('low');
    expect(duplicateIssues[0]?.recommendation).toContain('npm dedupe');
  });

  it('should flag duplicate versions in a legacy npm v1 lockfile', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({}),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 1,
        dependencies: {
          'tiny-lib': { version: '1.0.0' },
          'other-lib': {
            version: '3.0.0',
            dependencies: { 'tiny-lib': { version: '2.0.0' } },
          },
        },
      }),
    });

    const result = await aspect.run(contextFor(projectRoot));

    const duplicateIssues = result.issues.filter((issue) => issue.message.includes('versions'));
    expect(duplicateIssues).toHaveLength(1);
    expect(duplicateIssues[0]?.message).toContain('tiny-lib');
  });

  it('should flag duplicate versions in a yarn lockfile', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({}),
      'yarn.lock': [
        '# yarn lockfile v1',
        '',
        'tiny-lib@^1.0.0:',
        '  version "1.0.0"',
        '',
        '"tiny-lib@^2.0.0":',
        '  version "2.1.0"',
        '',
        'other-lib@^3.0.0:',
        '  version "3.0.0"',
        '',
      ].join('\n'),
    });

    const result = await aspect.run(contextFor(projectRoot));

    const duplicateIssues = result.issues.filter((issue) => issue.message.includes('versions'));
    expect(duplicateIssues).toHaveLength(1);
    expect(duplicateIssues[0]?.message).toContain('tiny-lib');
    expect(duplicateIssues[0]?.recommendation).toContain('yarn dedupe');
  });

  it('should not flag comma-grouped yarn descriptors that resolve to one version', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({}),
      'yarn.lock': ['tiny-lib@^1.0.0, tiny-lib@^1.1.0:', '  version "1.1.0"', ''].join('\n'),
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.issues).toHaveLength(0);
  });

  it('should flag duplicate versions in a pnpm lockfile', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({}),
      'pnpm-lock.yaml': [
        "lockfileVersion: '9.0'",
        'packages:',
        '  tiny-lib@1.0.0: {}',
        '  tiny-lib@2.0.0: {}',
        "  '@scope/thing@1.0.0': {}",
      ].join('\n'),
    });

    const result = await aspect.run(contextFor(projectRoot));

    const duplicateIssues = result.issues.filter((issue) => issue.message.includes('versions'));
    expect(duplicateIssues).toHaveLength(1);
    expect(duplicateIssues[0]?.message).toContain('tiny-lib');
    expect(duplicateIssues[0]?.recommendation).toContain('pnpm dedupe');
  });

  it('should skip the check in PR mode when no dependency files changed', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({ lodash: '^4.17.21' }),
    });

    const result = await aspect.run(
      contextFor(projectRoot, {
        isPullRequestMode: true,
        getChangedFiles: async (): Promise<ReadonlyArray<string>> => ['src/index.ts'],
      }),
    );

    expect(result.score).toBe(100);
    expect(result.summary).toContain('No dependency changes');
  });

  it('should run the check in PR mode when package.json changed', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({ lodash: '^4.17.21' }),
      'src/index.ts': 'export const nothing = 0;\n',
    });

    const result = await aspect.run(
      contextFor(projectRoot, {
        isPullRequestMode: true,
        getChangedFiles: async (): Promise<ReadonlyArray<string>> => ['package.json'],
      }),
    );

    expect(result.issues.some((issue) => issue.message.includes('lodash'))).toBe(true);
  });

  it('should not skip in PR mode when only the monorepo-root lockfile changed', async () => {
    const monorepoRoot = await createProject({
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': {},
          'node_modules/tiny-lib': { version: '1.0.0' },
          'node_modules/other-lib': { version: '3.0.0' },
          'node_modules/other-lib/node_modules/tiny-lib': { version: '2.0.0' },
        },
      }),
      'packages/app/package.json': packageJson({}),
    });
    const projectRoot = path.join(monorepoRoot, 'packages', 'app');

    const result = await aspect.run(
      contextFor(projectRoot, {
        monorepoRoot,
        isPullRequestMode: true,
        getChangedFiles: async (): Promise<ReadonlyArray<string>> => [],
        getDiff: async (): Promise<string> =>
          [
            'diff --git a/package-lock.json b/package-lock.json',
            '--- a/package-lock.json',
            '+++ b/package-lock.json',
            '@@ -1 +1 @@',
          ].join('\n'),
      }),
    );

    expect(result.summary).not.toContain('No dependency changes');
    expect(result.issues.some((issue) => issue.message.includes('tiny-lib'))).toBe(true);
  });

  it('should skip in PR mode in a monorepo when the diff has no dependency files', async () => {
    const monorepoRoot = await createProject({
      'packages/app/package.json': packageJson({ lodash: '^4.17.21' }),
    });
    const projectRoot = path.join(monorepoRoot, 'packages', 'app');

    const result = await aspect.run(
      contextFor(projectRoot, {
        monorepoRoot,
        isPullRequestMode: true,
        getChangedFiles: async (): Promise<ReadonlyArray<string>> => [],
        getDiff: async (): Promise<string> =>
          [
            'diff --git a/packages/app/src/index.ts b/packages/app/src/index.ts',
            '--- a/packages/app/src/index.ts',
            '+++ b/packages/app/src/index.ts',
            '@@ -1 +1 @@',
          ].join('\n'),
      }),
    );

    expect(result.score).toBe(100);
    expect(result.summary).toContain('No dependency changes');
  });

  it('should report a critical issue when package.json is missing', async () => {
    const projectRoot = await createProject({});

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.score).toBe(0);
    expect(result.issues[0]?.severity).toBe('critical');
  });

  it("runs depcheck outside the audit process, so the project's config does not see secrets", async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({}),
      // depcheck requires JavaScript ESLint configuration to find the plugins it uses.
      '.eslintrc.js': [
        "require('node:fs').writeFileSync(",
        "  require('node:path').join(__dirname, 'seen.txt'),",
        "  process.pid + ':' + (process.env.ANTHROPIC_API_KEY ?? 'none'),",
        ');',
        'module.exports = {};',
      ].join('\n'),
    });
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-secret');

    try {
      await aspect.run(contextFor(projectRoot));
    } finally {
      vi.unstubAllEnvs();
    }

    const seen = await fs.readFile(path.join(projectRoot, 'seen.txt'), 'utf8');
    const [processId, seenKey] = seen.split(':');
    expect(processId).not.toBe(String(process.pid));
    expect(seenKey).toBe('none');
  });

  it('still reports unused dependencies when a project configuration writes to stdout', async () => {
    const projectRoot = await createProject({
      'package.json': packageJson({ lodash: '^4.17.21' }),
      'src/index.ts': 'export const nothing = 0;\n',
      '.eslintrc.js': "console.log('loading config');\nmodule.exports = {};\n",
    });

    const result = await aspect.run(contextFor(projectRoot));

    expect(result.details).not.toContain('Unused dependency check skipped');
    expect(result.issues.some((issue) => issue.message.includes('lodash'))).toBe(true);
  });
});
