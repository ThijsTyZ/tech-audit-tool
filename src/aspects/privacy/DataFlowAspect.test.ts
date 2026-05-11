import { describe, it, expect } from 'vitest';

import { DataFlowAspect } from './DataFlowAspect';
import { type AuditContext } from '../../types';

describe('DataFlowAspect', () => {
  const aspect = new DataFlowAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('should return score 100 for clean files', async () => {
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'const data = await db.find({ userId: currentUser.id });',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should detect database query without filtering', async () => {
    const context = mockContext(['src/repo.ts'], {
      'src/repo.ts': 'const users = await User.find({});',
    });
    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(
      result.issues.some((issue) => issue.message.includes('Database query without filtering')),
    ).toBe(true);
  });

  it('should detect findAll without parameters', async () => {
    const context = mockContext(['src/repo.ts'], {
      'src/repo.ts': 'const all = await User.findAll();',
    });
    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('Database query without filtering')),
    ).toBe(true);
  });

  it('should flag missing delete endpoints when user routes exist', async () => {
    const context = mockContext(['src/routes.ts'], {
      'src/routes.ts': "app.get('/user/:id', getUser);",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('deletion endpoints'))).toBe(true);
  });

  it('should not flag delete endpoints when they exist', async () => {
    const context = mockContext(['src/routes.ts'], {
      'src/routes.ts': [
        "app.get('/user/:id', getUser);",
        "app.delete('/user/:id', deleteUser);",
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('deletion endpoints'))).toBe(false);
  });
});
