import { describe, it, expect } from 'vitest';

import { PrettierAspect } from './PrettierAspect';
import { type AuditContext } from '../../types';

describe('PrettierAspect', () => {
  const aspect = new PrettierAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: async (path: string) =>
        Promise.resolve(Boolean(fileContentMap[path] ?? files.includes(path))),
    }) as unknown as AuditContext;

  it('should return 100 score if .prettierrc exists', async () => {
    const context = mockContext(['.prettierrc'], {
      '.prettierrc': '{}',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should return 100 score if prettier config is in package.json', async () => {
    const context = mockContext(['package.json'], {
      'package.json': JSON.stringify({ prettier: {} }),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should return 0 score if prettier is missing', async () => {
    const context = mockContext(['package.json'], {
      'package.json': '{}',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('Missing Prettier configuration');
  });
});
