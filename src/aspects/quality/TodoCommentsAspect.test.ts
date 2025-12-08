import { describe, it, expect } from 'vitest';

import { TodoCommentsAspect } from './TodoCommentsAspect';
import { type AuditContext } from '../../types';

describe('TodoCommentsAspect', () => {
  const aspect = new TodoCommentsAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: async (path: string) => Promise.resolve(Boolean(fileContentMap[path])),
    }) as unknown as AuditContext;

  it('should detect TODO comments', async () => {
    const context = mockContext(['src/todo.ts'], {
      'src/todo.ts': '// TODO: Implement later',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message === 'TODO comment found');
    expect(issue).toBeDefined();
    expect(issue?.details).toBe('Implement later');
  });

  it('should detect FIXME comments with medium severity', async () => {
    const context = mockContext(['src/fixme.ts'], {
      'src/fixme.ts': '// FIXME: Broken logic',
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((index) => index.message === 'FIXME comment found');
    expect(issue?.severity).toBe('medium');
  });

  it('should detect BUG comments with high severity', async () => {
    const context = mockContext(['src/bug.ts'], {
      'src/bug.ts': '// BUG: Critical crash',
    });

    const result = await aspect.run(context);
    const issue = result.issues.find((index) => index.message === 'BUG comment found');
    expect(issue?.severity).toBe('high');
  });

  it('should return 100 score if no action items found', async () => {
    const context = mockContext(['src/clean.ts'], {
      'src/clean.ts': '// Just a normal comment',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });
});
