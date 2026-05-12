import { describe, it, expect } from 'vitest';

import { CostRiskAspect } from './CostRiskAspect';
import { type AuditContext } from '../../types';

describe('CostRiskAspect', () => {
  const aspect = new CostRiskAspect();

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

  it('should return score 100 for project without paid APIs', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { express: '4.18.0' } }),
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should detect paid API dependencies', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { openai: '4.0.0' } }),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Paid API'))).toBe(true);
  });

  it('should flag AI APIs without caching', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { openai: '4.0.0' } }),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('caching'))).toBe(true);
  });

  it('should not flag AI APIs when caching is present', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({
        dependencies: { openai: '4.0.0', 'lru-cache': '10.0.0' },
      }),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('without caching'))).toBe(false);
  });

  it('should flag missing rate limiting with paid APIs and server', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({
        dependencies: { express: '4.18.0', stripe: '12.0.0' },
      }),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('rate limiting'))).toBe(true);
  });
});
