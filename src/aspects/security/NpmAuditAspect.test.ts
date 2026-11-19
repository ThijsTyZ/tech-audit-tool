import { exec, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { NpmAuditAspect } from './NpmAuditAspect';
import { type AuditContext } from '../../types';

vi.mock('node:child_process', () => ({
  exec: vi.fn(),
  spawn: vi.fn(),
}));

type ExecCallback = (error: Error | null, result?: { stdout: string; stderr: string }) => void;

type Listener = (value: unknown) => void;

interface FakeStream {
  readonly on: (event: string, listener: Listener) => void;
}

interface FakeChildProcess extends FakeStream {
  readonly stdout: FakeStream;
  readonly stderr: FakeStream;
}

describe('NpmAuditAspect', () => {
  const aspect = new NpmAuditAspect();
  const temporaryDirectories: Array<string> = [];

  const createContext = async (
    files: ReadonlyArray<string>,
    overrides: Partial<AuditContext> = {},
  ): Promise<AuditContext> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'npm-audit-aspect-'));
    temporaryDirectories.push(projectRoot);
    for (const file of files) {
      await fs.writeFile(path.join(projectRoot, file), '');
    }
    return {
      projectRoot,
      files: [...files],
      isPullRequestMode: false,
      fileExists: async (filePath: string) => files.includes(filePath),
      getChangedFiles: async () => [],
      ...overrides,
    } as unknown as AuditContext;
  };

  /** Routes each `exec` command to a canned stdout; `npm audit` exits non-zero when it finds vulnerabilities. */
  const mockExec = (outputs: Record<string, string>): void => {
    (exec as unknown as Mock).mockImplementation(
      (command: string, _options: unknown, callback: ExecCallback) => {
        const stdout = outputs[command];
        if (stdout === undefined) {
          callback(new Error(`unexpected command: ${command}`));
        } else if (command === 'npm audit --json') {
          callback(Object.assign(new Error('npm audit exited with code 1'), { stdout }));
        } else {
          callback(null, { stdout, stderr: '' });
        }
      },
    );
  };

  /** Fakes the spawned `yarn` process: emits `stdout` as a single data chunk, then closes. */
  const mockSpawn = (stdout: string): void => {
    (spawn as unknown as Mock).mockImplementation((): FakeChildProcess => {
      const dataListeners: Array<Listener> = [];
      const closeListeners: Array<Listener> = [];
      setImmediate(() => {
        if (stdout) for (const listener of dataListeners) listener(Buffer.from(stdout));
        for (const listener of closeListeners) listener(stdout ? 1 : 0);
      });
      return {
        stdout: {
          on: (_event, listener): void => {
            dataListeners.push(listener);
          },
        },
        stderr: { on: (): void => undefined },
        on: (event, listener): void => {
          if (event === 'close') closeListeners.push(listener);
        },
      };
    });
  };

  const npmAuditOutput = (
    counts: Partial<Record<'info' | 'low' | 'moderate' | 'high' | 'critical', number>>,
    vulnerabilities: Record<string, unknown> = {},
  ): string =>
    JSON.stringify({
      metadata: {
        vulnerabilities: {
          info: 0,
          low: 0,
          moderate: 0,
          high: 0,
          critical: 0,
          total: 0,
          ...counts,
        },
      },
      vulnerabilities,
    });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  it('reports critical and high npm vulnerabilities as issues', async () => {
    const context = await createContext(['package-lock.json']);
    mockExec({
      'npm audit --json': npmAuditOutput(
        { critical: 1, high: 1, low: 1 },
        {
          minimist: {
            name: 'minimist',
            severity: 'critical',
            via: [{ title: 'Prototype Pollution', source: 1, url: '' }],
            effects: [],
            range: '<1.2.6',
            nodes: [],
            fixAvailable: { name: 'minimist', version: '1.2.8', isSemVerMajor: false },
          },
          axios: {
            name: 'axios',
            severity: 'high',
            via: ['follow-redirects'],
            effects: [],
            range: '<1.6.0',
            nodes: [],
            fixAvailable: true,
          },
          debug: {
            name: 'debug',
            severity: 'low',
            via: ['ReDoS'],
            effects: [],
            range: '<2.6.9',
            nodes: [],
            fixAvailable: true,
          },
        },
      ),
    });

    const result = await aspect.run(context);

    expect(result.issues.map((issue) => issue.severity)).toEqual(['critical', 'high']);
    expect(result.issues[0]?.recommendation).toBe('Update minimist to minimist 1.2.8');
    // 100 - 30 (critical) - 15 (high) - 1 (low)
    expect(result.score).toBe(54);
    expect(result.summary).toBe('Found 3 vulnerabilities (1 critical, 1 high).');
    expect(result.details).toContain('| `debug` | **LOW** | `<2.6.9` | ReDoS |');
  });

  it('returns a perfect score when npm audit finds nothing', async () => {
    const context = await createContext(['package-lock.json']);
    (exec as unknown as Mock).mockImplementation(
      (_command: string, _options: unknown, callback: ExecCallback) => {
        callback(null, { stdout: npmAuditOutput({}), stderr: '' });
      },
    );

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toBe('No vulnerabilities found.');
  });

  it('parses Yarn Classic NDJSON output', async () => {
    const context = await createContext(['yarn.lock']);
    mockExec({ 'yarn -v': '1.22.22\n' });
    mockSpawn(
      [
        JSON.stringify({
          type: 'auditAdvisory',
          data: {
            resolution: { id: 1, path: 'lodash' },
            advisory: {
              items: [],
              module_name: 'lodash',
              title: 'Command Injection',
              severity: 'high',
              vulnerable_versions: '<4.17.21',
              patched_versions: '>=4.17.21',
              recommendation: 'Upgrade to 4.17.21',
              url: '',
            },
          },
        }),
        JSON.stringify({
          type: 'auditSummary',
          data: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0 } },
        }),
      ].join('\n'),
    );

    const result = await aspect.run(context);

    expect(spawn).toHaveBeenCalledWith(
      'yarn',
      ['audit', '--json'],
      expect.objectContaining({ cwd: context.projectRoot }),
    );
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.recommendation).toBe('Upgrade to 4.17.21');
    expect(result.score).toBe(85);
    expect(result.details).toContain('Yarn version: 1 (Classic)');
  });

  it('parses Yarn Berry NDJSON output', async () => {
    const context = await createContext(['yarn.lock']);
    mockExec({ 'yarn -v': '4.5.0\n' });
    mockSpawn(
      JSON.stringify({
        value: 'semver',
        children: {
          ID: 1,
          Issue: 'ReDoS in semver',
          Severity: 'moderate',
          'Vulnerable Versions': '<7.5.2',
          'Tree Versions': ['7.5.1'],
          Dependents: ['app@workspace:.'],
        },
      }),
    );

    const result = await aspect.run(context);

    expect(spawn).toHaveBeenCalledWith(
      'yarn',
      ['npm', 'audit', '--json', '--recursive'],
      expect.anything(),
    );
    // Moderate findings lower the score but are not reported as individual issues
    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(95);
    expect(result.details).toContain('| `semver` | **MODERATE** | `<7.5.2` | ReDoS in semver |');
  });

  it('keeps package-manager credentials the user passed on explicitly for a Yarn audit', async () => {
    vi.stubEnv('TECH_AUDIT_PASS_ENV', 'YARN_NPM_AUTH_TOKEN');
    vi.stubEnv('YARN_NPM_AUTH_TOKEN', 'private-registry');
    vi.stubEnv('YARN_NPM_REGISTRY_SERVER', 'https://registry.example.com');
    vi.stubEnv('GITHUB_TOKEN', 'ghp-secret');
    try {
      const context = await createContext(['yarn.lock']);
      mockExec({ 'yarn -v': '4.5.0\n' });
      mockSpawn('');

      await aspect.run(context);

      const options = (spawn as unknown as Mock).mock.lastCall?.[2] as
        | { readonly env?: NodeJS.ProcessEnv }
        | undefined;
      expect(options?.env?.['YARN_NPM_AUTH_TOKEN']).toBe('private-registry');
      expect(options?.env).not.toHaveProperty('YARN_NPM_REGISTRY_SERVER');
      expect(options?.env).not.toHaveProperty('GITHUB_TOKEN');
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reports a missing lockfile', async () => {
    const context = await createContext([]);

    const result = await aspect.run(context);

    expect(result.score).toBe(50);
    expect(result.issues[0]?.message).toBe('Missing lockfile');
  });

  it('uses the lockfile in the monorepo root when the package has none', async () => {
    const monorepoRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'npm-audit-monorepo-'));
    temporaryDirectories.push(monorepoRoot);
    await fs.writeFile(path.join(monorepoRoot, 'package-lock.json'), '');
    const context = await createContext([], { monorepoRoot });
    mockExec({ 'npm audit --json': npmAuditOutput({}) });

    const result = await aspect.run(context);

    expect(exec).toHaveBeenCalledWith(
      'npm audit --json',
      expect.objectContaining({ cwd: monorepoRoot }),
      expect.any(Function),
    );
    expect(result.details).toContain('(in monorepo root)');
  });

  it('skips in pull request mode when no dependency manifests changed', async () => {
    const context = await createContext(['package-lock.json'], {
      isPullRequestMode: true,
      getChangedFiles: async () => ['src/index.ts'],
    });

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toBe('No dependency changes in this PR.');
    expect(exec).not.toHaveBeenCalled();
  });

  it('returns an execution error when npm audit output is not JSON', async () => {
    const context = await createContext(['package-lock.json']);
    mockExec({ 'npm audit --json': 'npm ERR! network' });

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.issues[0]?.severity).toBe('critical');
  });
});
