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
    const longContent = Array.from({ length: 601 }).fill('code').join('\n');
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
    const mediumContent = Array.from({ length: 301 }).fill('code').join('\n');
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
    const smallContent = Array.from({ length: 50 }).fill('code').join('\n');
    const context = mockContext(['src/small.ts'], {
      'src/small.ts': smallContent,
    });

    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(JSON.stringify([]));

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });
});
