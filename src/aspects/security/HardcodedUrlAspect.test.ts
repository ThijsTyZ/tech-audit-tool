import { describe, it, expect } from 'vitest';

import { HardcodedUrlAspect } from './HardcodedUrlAspect';
import { type AuditContext } from '../../types';

describe('HardcodedUrlAspect', () => {
  const aspect = new HardcodedUrlAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => Promise.resolve(fileContentMap[path] ?? ''),
      fileExists: async (path: string) => Promise.resolve(Boolean(fileContentMap[path])),
    }) as unknown as AuditContext;

  it('should detect http URLs', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': 'const url = "http://example.com";',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('http://example.com');
  });

  it('should detect https URLs', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': 'const url = "https://api.example.com";',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
  });

  it('should ignore localhost', async () => {
    const context = mockContext(['src/dev.ts'], {
      'src/dev.ts': 'const local = "http://localhost:3000";',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });

  it('should ignore comments', async () => {
    const context = mockContext(['src/docs.ts'], {
      'src/docs.ts': '// See https://example.com for docs',
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });
});
