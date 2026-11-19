import fs from 'node:fs/promises';
import os from 'node:os';
import { describe, it, expect, vi, beforeEach } from 'vitest';

import { type PullRequestInfo } from './githubApi';
import { cloneForPullRequestReview } from './repoCloner';

const mockExecFileAsync = vi.hoisted(() =>
  vi.fn<
    (
      command: string,
      commandArguments: ReadonlyArray<string>,
      options: Record<string, unknown>,
    ) => Promise<{ stdout: string; stderr: string }>
  >(),
);

vi.mock('node:child_process', () => ({
  execFile: (): void => {
    // Stub; the real calls go through promisify which is mocked below
  },
}));

vi.mock('node:util', async (importOriginal) => {
  const original = await importOriginal();
  return {
    ...(original as object),
    promisify: (): typeof mockExecFileAsync => mockExecFileAsync,
  };
});

vi.mock('node:fs/promises');
vi.mock('node:os');

describe('repoCloner', () => {
  const mockTemporaryDirectory = '/mock-tmp/tech-audit-abc123';
  const mockPrInfo: PullRequestInfo = {
    number: 123,
    title: 'Test PR',
    baseBranch: 'main',
    headBranch: 'feature/test',
    headSha: 'abc123',
    owner: 'owner',
    repo: 'repo',
    cloneUrl: 'https://github.com/owner/repo.git',
    isFromFork: false,
  };

  const mockForkPrInfo: PullRequestInfo = {
    ...mockPrInfo,
    isFromFork: true,
    forkCloneUrl: 'https://github.com/contributor/repo.git',
  };

  beforeEach(() => {
    vi.resetAllMocks();

    vi.mocked(os.tmpdir).mockReturnValue('/mock-tmp');
    vi.mocked(fs.mkdtemp).mockResolvedValue(mockTemporaryDirectory);
    vi.mocked(fs.rm).mockResolvedValue();
    vi.mocked(fs.access).mockRejectedValue(new Error('ENOENT'));

    mockExecFileAsync.mockResolvedValue({ stdout: '', stderr: '' });
  });

  describe('cloneForPullRequestReview', () => {
    it('should create a temp directory and clone the repo', async () => {
      const result = await cloneForPullRequestReview(mockPrInfo, 'test-token');

      expect(result.cloneDirectory).toBe(mockTemporaryDirectory);
      expect(result.baseBranchRef).toBe('origin/main');
      expect(typeof result.cleanup).toBe('function');
      expect(fs.mkdtemp).toHaveBeenCalledWith('/mock-tmp/tech-audit-');
    });

    it('should use http.extraHeader for authentication when cloning', async () => {
      await cloneForPullRequestReview(mockPrInfo, 'test-token');

      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'git',
        [
          '-c',
          'http.extraHeader=Authorization: Bearer test-token',
          'clone',
          '--depth=1',
          '--single-branch',
          '--branch',
          'feature/test',
          'https://github.com/owner/repo.git',
          mockTemporaryDirectory,
        ],
        expect.any(Object),
      );
    });

    it('should preserve Basic auth header when cloning with basic token', async () => {
      await cloneForPullRequestReview(mockPrInfo, 'Basic bXlwYXQ=');

      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'git',
        [
          '-c',
          'http.extraHeader=Authorization: Basic bXlwYXQ=',
          'clone',
          '--depth=1',
          '--single-branch',
          '--branch',
          'feature/test',
          'https://github.com/owner/repo.git',
          mockTemporaryDirectory,
        ],
        expect.any(Object),
      );
    });

    it('should fetch the base branch after cloning using http.extraHeader auth', async () => {
      await cloneForPullRequestReview(mockPrInfo, 'test-token');

      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'git',
        [
          '-c',
          'http.extraHeader=Authorization: Bearer test-token',
          'fetch',
          '--depth=50',
          'origin',
          '+refs/heads/main:refs/remotes/origin/main',
        ],
        expect.objectContaining({ cwd: mockTemporaryDirectory }),
      );
    });

    it('should throw a clear error when isFromFork is true but forkCloneUrl is missing', async () => {
      const forkPrInfoWithoutCloneUrl: PullRequestInfo = {
        ...mockPrInfo,
        isFromFork: true,
      };

      await expect(
        cloneForPullRequestReview(forkPrInfoWithoutCloneUrl, 'test-token'),
      ).rejects.toThrow(
        'Pull request is from a fork but no fork clone URL is available. Cannot clone the head branch.',
      );

      expect(fs.rm).toHaveBeenCalledWith(mockTemporaryDirectory, {
        recursive: true,
        force: true,
      });
    });

    it('should handle fork PRs by adding fork remote', async () => {
      await cloneForPullRequestReview(mockForkPrInfo, 'test-token');

      // Should clone the base repo first
      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'git',
        expect.arrayContaining([
          'clone',
          '--depth=1',
          '--single-branch',
          '--branch',
          'main',
        ]) as Array<string>,
        expect.any(Object),
      );

      // Should add fork remote with clean URL (no token embedded)
      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'git',
        ['remote', 'add', 'fork', 'https://github.com/contributor/repo.git'],
        expect.any(Object),
      );

      // Should fetch head branch from fork using http.extraHeader auth
      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'git',
        [
          '-c',
          'http.extraHeader=Authorization: Bearer test-token',
          'fetch',
          '--depth=50',
          'fork',
          'feature/test',
        ],
        expect.any(Object),
      );

      // Should checkout fork branch
      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'git',
        ['checkout', '-b', 'feature/test', 'fork/feature/test'],
        expect.any(Object),
      );
    });

    it('should install deps with npm ci when npm lockfile (package-lock.json) is present', async () => {
      vi.mocked(fs.access).mockImplementation(async (filePath) => {
        if (String(filePath).includes('package-lock.json')) {
          return;
        }
        throw new Error('ENOENT');
      });

      await cloneForPullRequestReview(mockPrInfo, 'test-token', { shouldInstallDeps: true });

      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'npm',
        ['ci', '--ignore-scripts'],
        expect.objectContaining({ cwd: mockTemporaryDirectory }),
      );
    });

    it('should install deps with npm install when no npm lockfile exists', async () => {
      await cloneForPullRequestReview(mockPrInfo, 'test-token', { shouldInstallDeps: true });

      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'npm',
        ['install', '--ignore-scripts'],
        expect.objectContaining({ cwd: mockTemporaryDirectory }),
      );
    });

    it('should install deps with pnpm when pnpm-lock.yaml is detected', async () => {
      vi.mocked(fs.access).mockImplementation(async (filePath) => {
        if (String(filePath).includes('pnpm-lock.yaml')) {
          return;
        }
        throw new Error('ENOENT');
      });

      await cloneForPullRequestReview(mockPrInfo, 'test-token', { shouldInstallDeps: true });

      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'pnpm',
        ['install', '--frozen-lockfile', '--ignore-scripts', '--ignore-pnpmfile'],
        expect.objectContaining({ cwd: mockTemporaryDirectory }),
      );
    });

    describe('with yarn.lock', () => {
      const mockYarnVersion = (version: string): void => {
        mockExecFileAsync.mockImplementation(async (command, commandArguments) => ({
          stdout: command === 'yarn' && commandArguments[0] === '--version' ? version : '',
          stderr: '',
        }));
      };

      beforeEach(() => {
        vi.mocked(fs.access).mockImplementation(async (filePath) => {
          if (String(filePath).includes('yarn.lock')) {
            return;
          }
          throw new Error('ENOENT');
        });
      });

      it('passes --ignore-scripts to Yarn Classic, also when the checkout has a .yarnrc.yml', async () => {
        mockYarnVersion('1.22.22\n');
        vi.mocked(fs.access).mockImplementation(async (filePath) => {
          if (String(filePath).includes('yarn.lock') || String(filePath).includes('.yarnrc.yml')) {
            return;
          }
          throw new Error('ENOENT');
        });

        await cloneForPullRequestReview(mockPrInfo, 'test-token', { shouldInstallDeps: true });

        expect(mockExecFileAsync).toHaveBeenCalledWith(
          'yarn',
          ['install', '--frozen-lockfile', '--ignore-scripts'],
          expect.objectContaining({
            cwd: mockTemporaryDirectory,
            env: expect.objectContaining({
              YARN_ENABLE_SCRIPTS: 'false',
              YARN_IGNORE_PATH: '1',
            }) as unknown,
          }),
        );
      });

      it('skips the whole build step for Yarn Berry, workspaces and built: true included', async () => {
        mockYarnVersion('4.5.0\n');

        await cloneForPullRequestReview(mockPrInfo, 'test-token', { shouldInstallDeps: true });

        expect(mockExecFileAsync).toHaveBeenCalledWith(
          'yarn',
          ['install', '--frozen-lockfile', '--mode=skip-build'],
          expect.objectContaining({ cwd: mockTemporaryDirectory }),
        );
      });

      it('skips the build step with --skip-builds on Yarn 2, which predates --mode', async () => {
        mockYarnVersion('2.4.3\n');

        await cloneForPullRequestReview(mockPrInfo, 'test-token', { shouldInstallDeps: true });

        expect(mockExecFileAsync).toHaveBeenCalledWith(
          'yarn',
          ['install', '--frozen-lockfile', '--skip-builds'],
          expect.objectContaining({ cwd: mockTemporaryDirectory }),
        );
      });

      it('asks the Yarn version under the install environment, ignoring a committed release', async () => {
        mockYarnVersion('4.5.0\n');

        await cloneForPullRequestReview(mockPrInfo, 'test-token', { shouldInstallDeps: true });

        expect(mockExecFileAsync).toHaveBeenCalledWith(
          'yarn',
          ['--version'],
          expect.objectContaining({
            env: expect.objectContaining({ YARN_IGNORE_PATH: '1' }) as unknown,
          }),
        );
      });

      it('does not install when the Yarn version cannot be established', async () => {
        mockYarnVersion('');

        await expect(
          cloneForPullRequestReview(mockPrInfo, 'test-token', { shouldInstallDeps: true }),
        ).rejects.toThrow('Could not determine the Yarn version');
        expect(
          mockExecFileAsync.mock.calls.some(
            (call) => call[0] === 'yarn' && call[1][0] === 'install',
          ),
        ).toBe(false);
      });

      it('installs without restrictions with shouldAllowInstallScripts', async () => {
        await cloneForPullRequestReview(mockPrInfo, 'test-token', {
          shouldInstallDeps: true,
          shouldAllowInstallScripts: true,
        });

        expect(mockExecFileAsync).toHaveBeenCalledWith(
          'yarn',
          ['install', '--frozen-lockfile'],
          expect.anything(),
        );
      });
    });

    it('runs lifecycle scripts only with shouldAllowInstallScripts', async () => {
      await cloneForPullRequestReview(mockPrInfo, 'test-token', {
        shouldInstallDeps: true,
        shouldAllowInstallScripts: true,
      });

      expect(mockExecFileAsync).toHaveBeenCalledWith(
        'npm',
        ['install'],
        expect.objectContaining({ cwd: mockTemporaryDirectory }),
      );
    });

    it('installs without the tool secrets in the environment', async () => {
      vi.stubEnv('ANTHROPIC_API_KEY', 'sk-secret');
      vi.stubEnv('GITHUB_TOKEN', 'ghp-secret');
      try {
        await cloneForPullRequestReview(mockPrInfo, 'test-token', { shouldInstallDeps: true });
      } finally {
        vi.unstubAllEnvs();
      }

      const installCall = mockExecFileAsync.mock.calls.find((call) => call[0] === 'npm');
      const environment = installCall?.[2]['env'] as Record<string, string> | undefined;
      expect(environment).toBeDefined();
      expect(environment).not.toHaveProperty('ANTHROPIC_API_KEY');
      expect(environment).not.toHaveProperty('GITHUB_TOKEN');
    });

    it('should not install deps when shouldInstallDeps is not set', async () => {
      await cloneForPullRequestReview(mockPrInfo, 'test-token');

      const installCalls = mockExecFileAsync.mock.calls.filter(
        (call) => call[0] === 'npm' || call[0] === 'pnpm' || call[0] === 'yarn',
      );
      expect(installCalls).toHaveLength(0);
    });

    it('should clean up temp directory on cleanup call', async () => {
      const result = await cloneForPullRequestReview(mockPrInfo, 'test-token');

      await result.cleanup();

      expect(fs.rm).toHaveBeenCalledWith(mockTemporaryDirectory, {
        recursive: true,
        force: true,
      });
    });

    it('should clean up on clone failure', async () => {
      mockExecFileAsync.mockRejectedValue(new Error('Clone failed'));

      await expect(cloneForPullRequestReview(mockPrInfo, 'test-token')).rejects.toThrow(
        'Clone failed',
      );

      expect(fs.rm).toHaveBeenCalledWith(mockTemporaryDirectory, {
        recursive: true,
        force: true,
      });
    });

    it('should keep the token out of the error of a failed authenticated git command', async () => {
      mockExecFileAsync.mockImplementation(async (_command, commandArguments) => {
        throw new Error(`Command failed: git ${commandArguments.join(' ')}`);
      });

      const failure = await cloneForPullRequestReview(mockPrInfo, 'secret-token').catch(
        (error: unknown) => error,
      );

      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toContain('Authorization: [REDACTED] clone');
      expect((failure as Error).message).not.toContain('secret-token');
    });

    it('should keep Basic credentials out of the warning when deepening the history fails', async () => {
      const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {
        // Keep the test output clean.
      });
      mockExecFileAsync.mockImplementation(async (_command, commandArguments) => {
        if (commandArguments.includes('--is-shallow-repository')) {
          return { stdout: 'true\n', stderr: '' };
        }
        if (commandArguments.some((argument) => argument.startsWith('--deepen='))) {
          throw new Error(`Command failed: git ${commandArguments.join(' ')}`);
        }
        return { stdout: '', stderr: '' };
      });

      const result = await cloneForPullRequestReview(mockPrInfo, 'Basic dXNlcjpwYXNz');

      expect(result.cloneDirectory).toBe(mockTemporaryDirectory);
      expect(consoleWarnSpy).toHaveBeenCalledTimes(1);
      const [warning] = consoleWarnSpy.mock.calls[0] as [string];
      expect(warning).toContain('Could not fetch more history');
      expect(warning).toContain('[REDACTED]');
      expect(warning).not.toContain('dXNlcjpwYXNz');
      consoleWarnSpy.mockRestore();
    });
  });
});
