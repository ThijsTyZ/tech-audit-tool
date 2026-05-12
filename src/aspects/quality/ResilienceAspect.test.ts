import { describe, it, expect } from 'vitest';

import { ResilienceAspect } from './ResilienceAspect';
import { type AuditContext } from '../../types';

describe('ResilienceAspect', () => {
  const aspect = new ResilienceAspect();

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

  it('should return score 100 for resilient React app', async () => {
    const context = mockContext(['src/App.tsx'], {
      'package.json': JSON.stringify({
        dependencies: {
          react: '18.0.0',
          'react-error-boundary': '4.0.0',
          '@sentry/react': '7.0.0',
        },
      }),
      'src/App.tsx': 'export const App = () => <div>Hello</div>;',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should flag missing error boundary in React app', async () => {
    const context = mockContext(['src/App.tsx'], {
      'package.json': JSON.stringify({
        dependencies: { react: '18.0.0', '@sentry/react': '7.0.0' },
      }),
      'src/App.tsx': 'export const App = () => <div>Hello</div>;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Error Boundary'))).toBe(true);
  });

  it('should flag missing monitoring', async () => {
    const context = mockContext(['src/App.tsx'], {
      'package.json': JSON.stringify({
        dependencies: { react: '18.0.0', 'react-error-boundary': '4.0.0' },
      }),
      'src/App.tsx': 'export const App = () => <div>Hello</div>;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('monitoring'))).toBe(true);
  });
});
