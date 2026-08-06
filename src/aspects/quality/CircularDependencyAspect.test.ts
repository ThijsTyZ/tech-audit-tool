import { describe, it, expect } from 'vitest';

import { CircularDependencyAspect } from './CircularDependencyAspect';
import { type AuditContext } from '../../types';
import { buildProjectGraph } from '../../utils/projectGraph';

describe('CircularDependencyAspect', () => {
  const aspect = new CircularDependencyAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext => {
    const context = {
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => Boolean(fileContentMap[filePath]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
      config: {},
    } as unknown as AuditContext;
    return {
      ...context,
      getProjectGraph: async () => buildProjectGraph(context),
    };
  };

  it('should detect a direct two-file circular dependency', async () => {
    const context = mockContext(['src/a.ts', 'src/b.ts'], {
      'src/a.ts': "import { b } from './b';\nexport const a = 1;",
      'src/b.ts': "import { a } from './a';\nexport const b = 2;",
    });

    const result = await aspect.run(context);
    expect(result.issues.length).toBeGreaterThan(0);
    expect(result.issues[0]?.message).toContain('Circular dependency detected');
    expect(result.score).toBeLessThan(100);
  });

  it('should return score 100 and no issues for acyclic imports', async () => {
    const context = mockContext(['src/a.ts', 'src/b.ts'], {
      'src/a.ts': "import { b } from './b';\nexport const a = 1;",
      'src/b.ts': 'export const b = 2;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toBe('No circular dependencies found.');
  });

  it('should return score 100 for an empty project', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should have a valid aspectId and aspectName', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.aspectId).toBe('circular-dependency');
    expect(result.aspectName).toBe('Circular Dependency Check');
  });
});
