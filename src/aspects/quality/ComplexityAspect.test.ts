import { describe, it, expect, vi, type Mock } from 'vitest';

import { ComplexityAspect } from './ComplexityAspect';
import { type AuditContext } from '../../types';
import * as dockerUtilities from '../../utils/docker';

vi.mock('../../utils/docker', () => ({
  ensureDockerImage: vi.fn(),
  runDockerContainer: vi.fn(),
}));

describe('ComplexityAspect', () => {
  const aspect = new ComplexityAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
    }) as unknown as AuditContext;

  it('should detect files with > 600 lines (critical)', async () => {
    const longContent = Array.from({ length: 601 }, () => 'code').join('\n');
    const context = mockContext(['src/long.ts'], {
      'src/long.ts': longContent,
    });

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify([
        {
          filePath: '/project/src/long.ts',
          messages: [
            {
              ruleId: 'max-lines',
              severity: 2,
              message: 'File has too many lines (> 600 lines)',
              line: 1,
              column: 1,
            },
          ],
        },
      ]),
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues[0]?.severity).toBe('high');
    expect(result.issues[0]?.message).toContain('> 600 lines');
  });

  it('should detect files with > 300 lines (warning)', async () => {
    const mediumContent = Array.from({ length: 301 }, () => 'code').join('\n');
    const context = mockContext(['src/medium.ts'], {
      'src/medium.ts': mediumContent,
    });

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify([
        {
          filePath: '/project/src/medium.ts',
          messages: [
            {
              ruleId: 'max-lines',
              severity: 1,
              message: 'File has too many lines (> 300 lines)',
              line: 1,
              column: 1,
            },
          ],
        },
      ]),
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    // Score penalty for 300 lines is smaller, but let's just check issue existence
    const issue = result.issues.find((index) => index.message.includes('> 300 lines'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('medium');
  });

  it('should return 100 score for small files', async () => {
    const smallContent = Array.from({ length: 50 }, () => 'code').join('\n');
    const context = mockContext(['src/small.ts'], {
      'src/small.ts': smallContent,
    });

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(JSON.stringify([]));

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should deduplicate issues at the same file:line, keeping only the highest severity', async () => {
    const context = mockContext(['src/complex.ts'], {});

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify([
        {
          filePath: '/project/src/complex.ts',
          messages: [
            {
              ruleId: 'max-params',
              severity: 2,
              message: 'Function has too many parameters',
              line: 10,
              column: 1,
            },
            {
              ruleId: 'complexity',
              severity: 2,
              message: 'Function has a complexity of 25.',
              line: 10,
              column: 1,
            },
          ],
        },
      ]),
    );

    const result = await aspect.run(context);

    // Both messages are on the same file:line — only the highest severity should remain
    const issuesAtLine10 = result.issues.filter((issue) => issue.line === 10);
    expect(issuesAtLine10).toHaveLength(1);
    // 'complexity of 25' → high; 'max-params' → medium; high wins
    expect(issuesAtLine10[0]?.severity).toBe('high');
  });

  it('should keep issues at different file:line locations as separate issues', async () => {
    const context = mockContext(['src/complex.ts'], {});

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify([
        {
          filePath: '/project/src/complex.ts',
          messages: [
            {
              ruleId: 'complexity',
              severity: 2,
              message: 'Function has a complexity of 25.',
              line: 5,
              column: 1,
            },
            {
              ruleId: 'complexity',
              severity: 2,
              message: 'Function has a complexity of 22.',
              line: 50,
              column: 1,
            },
          ],
        },
      ]),
    );

    const result = await aspect.run(context);

    // Two different lines — both issues should be kept
    expect(result.issues).toHaveLength(2);
  });
});
