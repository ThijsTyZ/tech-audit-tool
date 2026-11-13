import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { DependenciesAspect } from './DependenciesAspect';
import { FileSystemAuditContext } from '../../core/AuditContext';
import {
  createFakeAuditContext,
  exited,
  failedToRun,
  type FakeCommandOutcome,
} from '../../testUtils/fakeAuditContext';
import { type AuditContext } from '../../types';

const cleanAudit = JSON.stringify({
  metadata: { vulnerabilities: { high: 0, critical: 0, moderate: 0, low: 0, info: 0, total: 0 } },
});

function auditWith(counts: { high?: number; critical?: number; moderate?: number }): string {
  const high = counts.high ?? 0;
  const critical = counts.critical ?? 0;
  const moderate = counts.moderate ?? 0;
  return JSON.stringify({
    metadata: {
      vulnerabilities: {
        high,
        critical,
        moderate,
        low: 0,
        info: 0,
        total: high + critical + moderate,
      },
    },
    vulnerabilities: {
      lodash: { severity: 'high', via: [{ title: 'Prototype Pollution' }] },
    },
  });
}

const outdatedReact = JSON.stringify({
  react: { current: '17.0.0', latest: '18.0.0', wanted: '18.0.0' },
});

describe('DependenciesAspect', () => {
  const aspect = new DependenciesAspect();

  /** An installed project whose npm commands end the way the real ones do. */
  const installedProject = (
    commands: Record<string, FakeCommandOutcome>,
    packageJson = '{}',
  ): AuditContext =>
    createFakeAuditContext({
      files: ['package.json', 'package-lock.json', 'node_modules'],
      fileContents: { 'package.json': packageJson },
      commands,
    });

  it('should return 0 score if package.json is missing', async () => {
    const result = await aspect.run(createFakeAuditContext());
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('Missing package.json');
  });

  it('should report dependencies that are not installed', async () => {
    const result = await aspect.run(
      createFakeAuditContext({ fileContents: { 'package.json': '{}' } }),
    );
    expect(result.score).toBe(80);
    expect(result.issues[0]?.message).toBe('Dependencies not installed');
  });

  it('should detect outdated dependencies (npm outdated exits with 1)', async () => {
    const context = installedProject({
      'npm audit --json': cleanAudit,
      'npm outdated --json': exited(1, outdatedReact),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(98);
    const issue = result.issues.find((index) => index.message.includes('outdated packages'));
    expect(issue?.details).toContain('**react**: 17.0.0 -> 18.0.0');
    expect(issue?.filePath).toBe('package.json');
  });

  it('should point the outdated packages issue at the dependency line in package.json', async () => {
    const packageJsonContent = `{
  "dependencies": {
    "react": "^17.0.0"
  }
}`;
    const context = installedProject(
      { 'npm audit --json': cleanAudit, 'npm outdated --json': exited(1, outdatedReact) },
      packageJsonContent,
    );

    const result = await aspect.run(context);
    const issue = result.issues.find((index) => index.message.includes('outdated packages'));
    expect(issue?.filePath).toBe('package.json');
    expect(issue?.line).toBe(3);
  });

  it('should list at most 20 outdated packages and count a package called "error"', async () => {
    const outdated: Record<string, unknown> = {
      error: { current: '1.0.0', latest: '2.0.0', wanted: '1.0.0' },
    };
    for (let index = 0; index < 21; index += 1) {
      outdated[`package-${index.toString()}`] = {
        current: '1.0.0',
        latest: '2.0.0',
        wanted: '1.0.0',
      };
    }
    const context = installedProject({
      'npm audit --json': cleanAudit,
      'npm outdated --json': exited(1, JSON.stringify(outdated)),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(70);
    expect(result.issues[0]?.message).toBe('Found 22 outdated packages');
    expect(result.issues[0]?.details).toContain('...and 2 more.');
  });

  it('should detect audit vulnerabilities (npm audit exits with 1)', async () => {
    const context = installedProject({
      'npm audit --json': exited(1, auditWith({ high: 1 })),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(95);
    const issue = result.issues.find((index) => index.message.includes('security vulnerabilities'));
    expect(issue?.severity).toBe('high');
    expect(issue?.details).toContain('**lodash** [HIGH]: Prototype Pollution');
  });

  it('should rate the vulnerability issue by the worst severity found', async () => {
    const severityOf = async (audit: string): Promise<string | undefined> => {
      const result = await aspect.run(installedProject({ 'npm audit --json': exited(1, audit) }));
      return result.issues[0]?.severity;
    };

    expect(await severityOf(auditWith({ critical: 1, high: 2 }))).toBe('critical');
    expect(await severityOf(auditWith({ moderate: 3 }))).toBe('medium');
  });

  it('should return 100 score if no issues', async () => {
    const result = await aspect.run(installedProject({ 'npm audit --json': cleanAudit }));
    expect(result.score).toBe(100);
    expect(result.issues).toEqual([]);
  });

  it('should report a command that cannot start instead of scoring 100', async () => {
    const context = installedProject({
      'npm audit --json': failedToRun('spawn npm ENOENT'),
      'npm outdated --json': failedToRun('spawn npm ENOENT'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(80);
    expect(result.issues.map((issue) => issue.message)).toEqual([
      'Could not run `npm audit`',
      'Could not run `npm outdated`',
    ]);
    expect(result.issues[0]).toMatchObject({
      details: 'spawn npm ENOENT',
      isExecutionFailure: true,
    });
  });

  it('should report an error npm prints as JSON, and output that is not JSON', async () => {
    const context = installedProject({
      'npm audit --json': exited(
        1,
        JSON.stringify({
          error: { code: 'ENOLOCK', summary: 'This command requires a lockfile.' },
        }),
      ),
      'npm outdated --json': exited(1, 'npm ERR! network', 'request failed'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(80);
    expect(result.issues[0]?.details).toBe('This command requires a lockfile.');
    expect(result.issues[1]?.details).toBe('request failed');
  });

  it('should not read a response without vulnerability counts as a clean check', async () => {
    const scoreFor = async (auditOutput: string): Promise<number> => {
      const result = await aspect.run(
        installedProject({ 'npm audit --json': exited(1, auditOutput) }),
      );
      expect(result.issues[0]).toMatchObject({
        message: 'Could not run `npm audit`',
        details: 'Unexpected output (exit code 1).',
        isExecutionFailure: true,
      });
      return result.score;
    };

    expect(await scoreFor('{}')).toBe(90);
    expect(await scoreFor('[]')).toBe(90);
    expect(await scoreFor(JSON.stringify({ metadata: { vulnerabilities: {} } }))).toBe(90);
  });

  it('should not read an empty outdated list with a failing exit code as up to date', async () => {
    const result = await aspect.run(
      installedProject({
        'npm audit --json': cleanAudit,
        'npm outdated --json': exited(1, '{}'),
      }),
    );

    expect(result.score).toBe(90);
    expect(result.issues[0]?.message).toBe('Could not run `npm outdated`');
  });

  it('should skip a pull request without dependency changes', async () => {
    const context = createFakeAuditContext({
      fileContents: { 'package.json': '{}' },
      overrides: { isPullRequestMode: true, getChangedFiles: async () => ['src/app.ts'] },
    });

    const result = await aspect.run(context);
    expect(result.summary).toBe('No dependency changes in this PR.');
  });
});

// The real context never rejects on a failing command; these tests keep the aspect honest
// about that by running a stand-in `npm` executable through the real FileSystemAuditContext.
describe.skipIf(process.platform === 'win32')('DependenciesAspect on a real context', () => {
  const temporaryDirectories: Array<string> = [];

  afterEach(async () => {
    vi.unstubAllEnvs();
    await Promise.all(
      temporaryDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true })),
    );
  });

  const createProject = async (): Promise<FileSystemAuditContext> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'dependencies-aspect-'));
    temporaryDirectories.push(projectRoot);
    await fs.mkdir(path.join(projectRoot, 'node_modules'));
    await fs.writeFile(
      path.join(projectRoot, 'package.json'),
      JSON.stringify({ dependencies: { lodash: '4.17.0', react: '^17.0.0' } }, null, 2),
    );
    return new FileSystemAuditContext(projectRoot, ['package.json']);
  };

  /** Puts a directory with only the given executables on the PATH. */
  const usePath = async (executables: Record<string, string>): Promise<void> => {
    const binDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'dependencies-aspect-bin-'));
    temporaryDirectories.push(binDirectory);
    for (const [name, script] of Object.entries(executables)) {
      await fs.writeFile(path.join(binDirectory, name), script, { mode: 0o755 });
    }
    vi.stubEnv('PATH', binDirectory);
  };

  it('reports a vulnerable and an outdated dependency', async () => {
    const context = await createProject();
    await usePath({
      npm: `#!/bin/sh
if [ "$1" = "audit" ]; then
  echo '${auditWith({ high: 1 })}'
else
  echo '${outdatedReact}'
fi
exit 1
`,
    });

    const result = await new DependenciesAspect().run(context);

    expect(result.score).toBe(93);
    expect(result.issues.map((issue) => issue.message)).toEqual([
      'Found 1 security vulnerabilities',
      'Found 1 outdated packages',
    ]);
    expect(result.issues[1]).toMatchObject({ filePath: 'package.json', line: 4 });
  });

  it('reports a missing npm binary as an execution problem', async () => {
    const context = await createProject();
    await usePath({});

    const result = await new DependenciesAspect().run(context);

    expect(result.score).toBe(80);
    expect(result.issues.map((issue) => issue.message)).toEqual([
      'Could not run `npm audit`',
      'Could not run `npm outdated`',
    ]);
    expect(result.issues[0]?.details).toContain('ENOENT');
  });
});
