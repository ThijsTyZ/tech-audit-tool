import { describe, it, expect } from 'vitest';

import { RenderPerformanceAspect } from './RenderPerformanceAspect';
import { type AuditContext } from '../../types';

describe('RenderPerformanceAspect', () => {
  const aspect = new RenderPerformanceAspect();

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
    const context = mockContext(['src/App.tsx'], {
      'src/App.tsx': 'export const App = () => <div>Hello</div>;',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should detect inline object in JSX props', async () => {
    const context = mockContext(['src/App.tsx'], {
      'src/App.tsx': 'return <Component style={{ color: "red" }} />;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Inline object'))).toBe(true);
  });

  it('should detect inline arrow function in JSX props', async () => {
    const context = mockContext(['src/App.tsx'], {
      'src/App.tsx': 'return <Button onClick={() => handleClick(id)} />;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Inline function'))).toBe(true);
  });

  it('should not flag non-JSX files', async () => {
    const context = mockContext(['src/utils.ts'], {
      'src/utils.ts': 'const obj = { color: "red" };',
    });
    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
  });
});
