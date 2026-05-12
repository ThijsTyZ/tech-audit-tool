import { describe, it, expect } from 'vitest';

import { ScalabilityAspect } from './ScalabilityAspect';
import { type AuditContext } from '../../types';

describe('ScalabilityAspect', () => {
  const aspect = new ScalabilityAspect();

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

  it('should return score 100 for project without scalability concerns', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({ dependencies: { react: '18.0.0' } }),
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should flag missing caching for API-heavy server apps', async () => {
    const context = mockContext(
      Array.from({ length: 6 }, (_, index) => `src/route${index.toString()}.ts`),
      {
        'package.json': JSON.stringify({
          dependencies: { express: '4.18.0', axios: '1.6.0' },
        }),
        ...Object.fromEntries(
          Array.from({ length: 6 }, (_, index) => [
            `src/route${index.toString()}.ts`,
            "import axios from 'axios';",
          ]),
        ),
      },
    );
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('caching'))).toBe(true);
  });

  it('should not flag caching when cache library is present', async () => {
    const context = mockContext(['src/app.ts'], {
      'package.json': JSON.stringify({
        dependencies: { express: '4.18.0', redis: '4.0.0' },
      }),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('caching strategy'))).toBe(false);
  });
});
