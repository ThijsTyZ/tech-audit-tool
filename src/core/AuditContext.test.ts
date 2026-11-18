import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FileSystemAuditContext } from './AuditContext';

vi.mock('node:fs/promises');

/** Number of `git diff` invocations among the recorded `execGitCommand` calls. */
function countDiffCalls(calls: ReadonlyArray<[Array<string>]>): number {
  return calls.filter(([[command]]) => command === 'diff').length;
}

describe('FileSystemAuditContext', () => {
  const mockProjectRoot = '/test/project';
  const mockFiles = ['/test/project/src/index.ts', '/test/project/package.json'];

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('PR Mode Initialization', () => {
    it('sets isPullRequestMode to false when pullRequestBase is not provided', () => {
      const context = new FileSystemAuditContext(mockProjectRoot, mockFiles);
      expect(context.isPullRequestMode).toBe(false);
    });

    it('sets isPullRequestMode to true when pullRequestBase is provided', () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );
      expect(context.isPullRequestMode).toBe(true);
    });

    it('uses HEAD as default pullRequestHead', () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );
      expect(context.pullRequestHead).toBe('HEAD');
    });
  });

  describe('getChangedFiles', () => {
    it('returns empty array if not in PR mode', async () => {
      const context = new FileSystemAuditContext(mockProjectRoot, mockFiles);
      const files = await context.getChangedFiles();
      expect(files).toEqual([]);
    });

    it('returns empty array and logs error when git command fails', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );

      vi.spyOn(
        context as unknown as {
          execGitCommand: (gitArguments: Array<string>) => Promise<string>;
        },
        'execGitCommand',
      ).mockRejectedValue(new Error('fatal: not a git repository'));

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const files = await context.getChangedFiles();

      expect(files).toEqual([]);
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Failed to get changed files from git:',
        expect.any(Error),
      );
    });

    it('returns absolute paths of changed files within the project', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        mockProjectRoot, // monorepoRoot same as projectRoot for this test
        {},
        'main',
      );

      // Mock execGitCommand to return some git diff output
      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('src/index.ts\npackage.json\n');

      const files = await context.getChangedFiles();

      expect(execGitCommandSpy).toHaveBeenCalledWith(['diff', '--name-only', 'main', 'HEAD']);
      expect(files).toEqual([
        path.resolve(mockProjectRoot, 'src/index.ts'),
        path.resolve(mockProjectRoot, 'package.json'),
      ]);
    });

    it('filters out files not in the project scope', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        '/test', // monorepoRoot is above projectRoot
        {},
        'main',
      );

      // Mock execCommand to return files inside and outside the project
      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('project/src/index.ts\nother-project/file.ts\n');

      const files = await context.getChangedFiles();

      expect(execGitCommandSpy).toHaveBeenCalledWith(['diff', '--name-only', 'main', 'HEAD']);
      expect(files).toEqual([path.resolve('/test', 'project/src/index.ts')]);
    });

    it('memoizes the result and only calls git once on repeated invocations', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        mockProjectRoot,
        {},
        'main',
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('src/index.ts\n');

      const firstResult = await context.getChangedFiles();
      const secondResult = await context.getChangedFiles();

      // The diff base (merge-base) is resolved once on top of the single diff itself.
      expect(countDiffCalls(execGitCommandSpy.mock.calls)).toBe(1);
      expect(
        execGitCommandSpy.mock.calls.filter(([[command]]) => command === 'merge-base'),
      ).toHaveLength(1);
      expect(firstResult).toBe(secondResult);
    });
  });

  describe('getDiff', () => {
    it('returns empty string if not in PR mode', async () => {
      const context = new FileSystemAuditContext(mockProjectRoot, mockFiles);
      const diff = await context.getDiff();
      expect(diff).toBe('');
    });

    it('returns empty string and logs error when git command fails', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );

      vi.spyOn(
        context as unknown as {
          execGitCommand: (gitArguments: Array<string>) => Promise<string>;
        },
        'execGitCommand',
      ).mockRejectedValue(new Error('fatal: not a git repository'));

      const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const diff = await context.getDiff();

      expect(diff).toBe('');
      expect(consoleErrorSpy).toHaveBeenCalledWith(
        'Failed to get diff from git:',
        expect.any(Error),
      );
    });

    it('calls git diff with correct branches', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
        'feature-branch',
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('mock diff content');

      const diff = await context.getDiff();

      expect(execGitCommandSpy).toHaveBeenCalledWith(['diff', 'main', 'feature-branch']);
      expect(diff).toBe('mock diff content');
    });

    it('diffs against the merge-base of base and head instead of the base tip', async () => {
      const mergeBase = 'a'.repeat(40);
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
        'feature-branch',
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockImplementation(async (gitArguments) =>
          gitArguments[0] === 'merge-base' ? `${mergeBase}\n` : 'mock diff content',
        );

      await context.getDiff();
      await context.getChangedFiles();

      expect(execGitCommandSpy).toHaveBeenCalledWith(['merge-base', 'main', 'feature-branch']);
      expect(execGitCommandSpy).toHaveBeenCalledWith(['diff', mergeBase, 'feature-branch']);
      expect(execGitCommandSpy).toHaveBeenCalledWith([
        'diff',
        '--name-only',
        mergeBase,
        'feature-branch',
      ]);
    });

    it('calls git diff with specific file path if provided', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('mock file diff content');

      const diff = await context.getDiff('src/index.ts');

      expect(execGitCommandSpy).toHaveBeenCalledWith([
        'diff',
        'main',
        'HEAD',
        '--',
        'src/index.ts',
      ]);
      expect(diff).toBe('mock file diff content');
    });

    it('normalizes absolute file path to relative before passing to git diff', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('mock file diff content');

      const diff = await context.getDiff(`${mockProjectRoot}/src/index.ts`);

      expect(execGitCommandSpy).toHaveBeenCalledWith([
        'diff',
        'main',
        'HEAD',
        '--',
        'src/index.ts',
      ]);
      expect(diff).toBe('mock file diff content');
    });

    it('normalizes absolute path outside project root using relative notation', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('mock diff content');

      await context.getDiff('/other/project/file.ts');

      expect(execGitCommandSpy).toHaveBeenCalledWith([
        'diff',
        'main',
        'HEAD',
        '--',
        path.relative(mockProjectRoot, '/other/project/file.ts'),
      ]);
    });

    it('returns empty string when git command fails', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );

      vi.spyOn(
        context as unknown as {
          execGitCommand: (gitArguments: Array<string>) => Promise<string>;
        },
        'execGitCommand',
      ).mockRejectedValue(new Error('fatal: outside repository'));

      const diff = await context.getDiff(`${mockProjectRoot}/src/index.ts`);

      expect(diff).toBe('');
    });

    it('memoizes results per file path and only calls git once per unique key', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('mock diff content');

      const firstResult = await context.getDiff('src/index.ts');
      const secondResult = await context.getDiff('src/index.ts');

      // The diff base (merge-base) is resolved once on top of the single diff itself.
      expect(countDiffCalls(execGitCommandSpy.mock.calls)).toBe(1);
      expect(
        execGitCommandSpy.mock.calls.filter(([[command]]) => command === 'merge-base'),
      ).toHaveLength(1);
      expect(firstResult).toBe(secondResult);
    });

    it('uses separate cache entries for different file paths', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        'main',
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockImplementation(async (gitArguments) => {
          if (gitArguments[0] !== 'diff') return '';
          return `diff for ${path.basename(gitArguments.at(-1) ?? '')}`;
        });

      const indexDiff = await context.getDiff('src/index.ts');
      const packageDiff = await context.getDiff('package.json');
      const indexDiffAgain = await context.getDiff('src/index.ts');

      expect(countDiffCalls(execGitCommandSpy.mock.calls)).toBe(2);
      expect(indexDiff).toBe('diff for index.ts');
      expect(packageDiff).toBe('diff for package.json');
      expect(indexDiffAgain).toBe('diff for index.ts');
    });
  });

  describe('staged changes mode', () => {
    it('sets isPullRequestMode to true when useStagedChanges is set, even without a pullRequestBase', () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        undefined,
        'HEAD',
        true,
      );
      expect(context.isPullRequestMode).toBe(true);
    });

    it('reads changed files from the git index instead of a base/head range', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        mockProjectRoot,
        {},
        undefined,
        'HEAD',
        true,
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('src/index.ts\n');

      const files = await context.getChangedFiles();

      expect(execGitCommandSpy).toHaveBeenCalledWith([
        'diff',
        '--cached',
        '--name-only',
        '--diff-filter=ACMR',
      ]);
      expect(files).toEqual([path.resolve(mockProjectRoot, 'src/index.ts')]);
    });

    it('reads the diff against the git index instead of a base/head range', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        undefined,
        'HEAD',
        true,
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('mock staged diff');

      const diff = await context.getDiff('src/index.ts');

      expect(execGitCommandSpy).toHaveBeenCalledWith(['diff', '--cached', '--', 'src/index.ts']);
      expect(diff).toBe('mock staged diff');
    });

    it('reads file content from the git index rather than the working tree', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        undefined,
        'HEAD',
        true,
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('staged content');

      const content = await context.readFile('src/index.ts');

      expect(execGitCommandSpy).toHaveBeenCalledWith(['show', ':src/index.ts']);
      expect(content).toBe('staged content');
    });

    it('normalizes an absolute file path to a repo-relative one for git show', async () => {
      const context = new FileSystemAuditContext(
        mockProjectRoot,
        mockFiles,
        undefined,
        undefined,
        undefined,
        {},
        undefined,
        'HEAD',
        true,
      );

      const execGitCommandSpy = vi
        .spyOn(
          context as unknown as {
            execGitCommand: (gitArguments: Array<string>) => Promise<string>;
          },
          'execGitCommand',
        )
        .mockResolvedValue('staged content');

      await context.readFile(`${mockProjectRoot}/src/index.ts`);

      expect(execGitCommandSpy).toHaveBeenCalledWith(['show', ':src/index.ts']);
    });
  });

  describe('runCommand', () => {
    const context = new FileSystemAuditContext(process.cwd(), []);

    it('returns the output and exit code of a command that succeeds', async () => {
      const result = await context.runCommand(process.execPath, ['-e', 'console.log("ok")']);

      expect(result).toEqual({ stdout: 'ok\n', stderr: '', exitCode: 0 });
    });

    it('returns the output and exit code of a command that exits with an error', async () => {
      const result = await context.runCommand(process.execPath, [
        '-e',
        'console.log("found"); console.error("bad"); process.exit(3)',
      ]);

      expect(result).toEqual({ stdout: 'found\n', stderr: 'bad\n', exitCode: 3 });
    });

    it('reports a command that cannot start as a failure without an exit code', async () => {
      const result = await context.runCommand('tech-audit-no-such-binary', []);

      expect(result.exitCode).toBeUndefined();
      expect(result.failure).toContain('ENOENT');
      expect(result.stdout).toBe('');
    });

    it('reports a command that runs past the aspect timeout as a failure', async () => {
      const slowContext = new FileSystemAuditContext(
        process.cwd(),
        [],
        undefined,
        undefined,
        undefined,
        { aspectTimeoutMs: 200 },
      );

      const result = await slowContext.runCommand(process.execPath, [
        '-e',
        'setTimeout(() => undefined, 60000)',
      ]);

      expect(result.exitCode).toBeUndefined();
      expect(result.failure).toBeDefined();
    });
  });

  describe('project command environment', () => {
    const printEnvironment = 'process.stdout.write(JSON.stringify(process.env))';
    const context = new FileSystemAuditContext(process.cwd(), []);

    beforeEach(() => {
      vi.stubEnv('ANTHROPIC_API_KEY', 'sk-secret');
      vi.stubEnv('GITHUB_TOKEN', 'ghp-secret');
    });

    afterEach(() => {
      vi.unstubAllEnvs();
    });

    it.each([
      [
        'runCommand',
        async (): Promise<string> => {
          const result = await context.runCommand(process.execPath, ['-e', printEnvironment]);
          return result.stdout;
        },
      ],
      [
        'execCommandWithArgs',
        async (): Promise<string> =>
          context.execCommandWithArgs(process.execPath, ['-e', printEnvironment]),
      ],
      [
        'execCommand',
        async (): Promise<string> =>
          context.execCommand(`"${process.execPath}" -e "${printEnvironment}"`),
      ],
    ])('keeps the tool secrets away from a command spawned with %s', async (_name, run) => {
      const environment = JSON.parse(await run()) as Record<string, string>;

      expect(environment).not.toHaveProperty('ANTHROPIC_API_KEY');
      expect(environment).not.toHaveProperty('GITHUB_TOKEN');
      expect(environment['PATH'] ?? environment['Path']).toBeDefined();
    });
  });
});
