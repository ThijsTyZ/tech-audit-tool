import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

import { MutationTestingAspect } from './MutationTestingAspect';
import { type AuditContext } from '../../types';
import * as dockerUtilities from '../../utils/docker';

vi.mock('../../utils/docker', () => ({
  ensureDockerImage: vi.fn(),
  runDockerContainer: vi.fn(),
}));

function mockContext(
  packageJsonContent: string | undefined,
  overrides: Partial<AuditContext> = {},
): AuditContext {
  return {
    projectRoot: '/test',
    files: [],
    isPullRequestMode: false,
    config: {},
    readFile: async (filePath: string) =>
      filePath === 'package.json' && packageJsonContent !== undefined ? packageJsonContent : '',
    fileExists: async (filePath: string) =>
      filePath === 'package.json' && packageJsonContent !== undefined,
    getChangedFiles: async () => [],
    ...overrides,
  } as unknown as AuditContext;
}

const vitestPackageJson = JSON.stringify({
  name: 'sample',
  devDependencies: { vitest: '^2.0.0' },
});

describe('MutationTestingAspect', () => {
  const aspect = new MutationTestingAspect();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips with a perfect score when there is no package.json', async () => {
    const result = await aspect.run(mockContext(undefined));

    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('No package.json');
    expect(dockerUtilities.runDockerContainer).not.toHaveBeenCalled();
  });

  it('skips with a perfect score when no supported test runner is present', async () => {
    const packageJson = JSON.stringify({ name: 'sample', devDependencies: { mocha: '^10.0.0' } });

    const result = await aspect.run(mockContext(packageJson));

    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('No supported test runner');
    expect(dockerUtilities.runDockerContainer).not.toHaveBeenCalled();
  });

  it('reports a graceful skip when the Docker runner itself decides mutation testing is unsupported', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify({ status: 'skipped', reason: 'No mutable source files found.' }),
    );

    const result = await aspect.run(mockContext(vitestPackageJson));

    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('No mutable source files found.');
  });

  it('scores the mutation run and reports surviving-mutant hotspots', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify({
        status: 'success',
        mutationScore: 75,
        killed: 30,
        survived: 10,
        timeout: 0,
        noCoverage: 0,
        ignored: 0,
        total: 40,
        files: [
          {
            filePath: 'src/foo.ts',
            survived: 10,
            total: 15,
            examples: [
              { mutatorName: 'ConditionalExpression', line: 12, description: 'flipped >' },
            ],
          },
        ],
      }),
    );

    const result = await aspect.run(mockContext(vitestPackageJson));

    expect(result.score).toBe(75);
    expect(result.summary).toContain('75%');
    expect(result.issues).toHaveLength(1);
    const issue = result.issues[0];
    expect(issue?.filePath).toBe('src/foo.ts');
    expect(issue?.severity).toBe('high');
    expect(issue?.line).toBe(12);
  });

  it('returns a score of 0 with an execution-failure issue when the runner reports an error', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify({ status: 'error', message: 'npm install failed' }),
    );

    const result = await aspect.run(mockContext(vitestPackageJson));

    expect(result.score).toBe(0);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.isExecutionFailure).toBe(true);
    expect(result.issues[0]?.message).toContain('npm install failed');
  });

  it('returns a score of 0 when Docker itself fails to run', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockImplementation(() => {
      throw new Error('Docker daemon is not running.');
    });

    const result = await aspect.run(mockContext(vitestPackageJson));

    expect(result.score).toBe(0);
    expect(result.details).toContain('Docker daemon is not running.');
  });

  it('returns a score of 0 with an execution-failure issue when package.json is malformed', async () => {
    const result = await aspect.run(mockContext('{ not valid json'));

    expect(result.score).toBe(0);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.isExecutionFailure).toBe(true);
    expect(dockerUtilities.runDockerContainer).not.toHaveBeenCalled();
  });

  it('resolves the aspect timeout from config and passes it to the Docker call', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify({ status: 'skipped', reason: 'n/a' }),
    );

    await aspect.run(
      mockContext(vitestPackageJson, {
        config: { aspectTimeouts: { 'mutation-testing': 1_800_000 } },
      } as Partial<AuditContext>),
    );

    expect(dockerUtilities.runDockerContainer).toHaveBeenCalledWith(
      expect.any(String),
      '/test',
      expect.any(Object),
      { timeoutMs: 1_800_000 },
    );
  });

  it('mounts the monorepo root and passes the subproject path when auditing a workspace package', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify({ status: 'skipped', reason: 'n/a' }),
    );

    await aspect.run(
      mockContext(vitestPackageJson, {
        projectRoot: '/repo/packages/app',
        monorepoRoot: '/repo',
      } as Partial<AuditContext>),
    );

    expect(dockerUtilities.runDockerContainer).toHaveBeenCalledWith(
      expect.any(String),
      '/repo',
      { MUTATION_SUBPROJECT_PATH: 'packages/app' },
      expect.objectContaining({ timeoutMs: expect.any(Number) as number }),
    );
  });
});
