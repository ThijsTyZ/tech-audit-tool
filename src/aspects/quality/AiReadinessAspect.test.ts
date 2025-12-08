import { describe, it, expect } from 'vitest';

import { AiReadinessAspect } from './AiReadinessAspect';
import { type AuditContext } from '../../types';

describe('AiReadinessAspect', () => {
  const aspect = new AiReadinessAspect();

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

  it('should return 100 score if all AI configurations are present', async () => {
    const context = mockContext(
      ['.cursorrules', '.ai/README.md', '.github/copilot-instructions.md', '.claude/config.json'],
      {
        '.cursorrules': 'rules',
        '.ai/README.md': 'docs',
        '.github/copilot-instructions.md': 'instructions',
        '.claude/config.json': '{}',
      },
    );

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should deduct points for missing cursor rules', async () => {
    const context = mockContext(
      ['.ai/README.md', '.github/copilot-instructions.md', '.claude/config.json'],
      {
        '.ai/README.md': 'docs',
        '.github/copilot-instructions.md': 'instructions',
        '.claude/config.json': '{}',
      },
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message === 'Missing Cursor Configuration');
    expect(issue).toBeDefined();
  });

  it('should return 0 score if no AI configuration is present', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
  });
});
