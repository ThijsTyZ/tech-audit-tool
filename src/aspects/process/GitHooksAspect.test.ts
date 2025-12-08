import { describe, it, expect } from 'vitest';

import { GitHooksAspect } from './GitHooksAspect';
import { type AuditContext } from '../../types';

describe('GitHooksAspect', () => {
  const aspect = new GitHooksAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: (path: string) => {
        if (fileContentMap[path] !== undefined || files.includes(path)) return true;
        // Check if it's a directory
        return files.some((f) => f.startsWith(`${path}/`));
      },
    }) as unknown as AuditContext;

  it('should detect Husky configuration (.husky folder)', async () => {
    const context = mockContext(['.husky/pre-commit'], {
      '.husky/pre-commit': 'npm test',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Husky');
  });

  it('should detect pre-commit configuration file', async () => {
    const context = mockContext(['.pre-commit-config.yaml'], {
      '.pre-commit-config.yaml': 'repos: []',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('pre-commit');
  });

  it('should detect Lefthook configuration', async () => {
    const context = mockContext(['lefthook.yml'], {
      'lefthook.yml': 'pre-commit: commands: ...',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Lefthook');
  });

  it('should return 0 score if no git hooks found', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('No git hooks configuration found');
  });
});
