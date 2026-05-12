import { describe, it, expect } from 'vitest';

import { ConcernSeparationAspect } from './ConcernSeparationAspect';
import { type AuditContext } from '../../types';

describe('ConcernSeparationAspect', () => {
  const aspect = new ConcernSeparationAspect();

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

  it('should return score 100 for clean project', async () => {
    const context = mockContext(['src/components/App.tsx', 'src/hooks/useData.ts'], {
      'src/components/App.tsx': 'export const App = () => <div>Hello</div>;',
      'src/hooks/useData.ts': "import { useQuery } from 'react-query';",
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });

  it('should detect API calls directly in component files', async () => {
    const context = mockContext(['src/UserList.tsx'], {
      'src/UserList.tsx': [
        "import React from 'react';",
        'export const UserList = () => {',
        "  const data = await fetch('/api/users');",
        '  return <div>{data}</div>;',
        '};',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(
      result.issues.some((issue) => issue.message.includes('API call directly in component')),
    ).toBe(true);
  });

  it('should not flag API calls in hooks or services', async () => {
    const context = mockContext(['src/hooks/useUsers.ts'], {
      'src/hooks/useUsers.ts': "const data = await fetch('/api/users');",
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('API call directly'))).toBe(false);
  });

  it('should detect exported mutable variables', async () => {
    const context = mockContext(['src/state.ts'], {
      'src/state.ts': 'export let currentUser = null;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Exported mutable variable'))).toBe(
      true,
    );
  });

  it('should detect window/globalThis assignments', async () => {
    const context = mockContext(['src/init.ts'], {
      'src/init.ts': 'window.appConfig = loadConfig();',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('window/globalThis'))).toBe(true);
  });

  it('should detect mixed state management', async () => {
    const context = mockContext(['src/StoreA.ts', 'src/StoreB.ts', 'src/StoreC.ts'], {
      'src/StoreA.ts': "import { useSelector } from 'react-redux';",
      'src/StoreB.ts': 'const ctx = createContext({});',
      'src/StoreC.ts': 'const store = create((set) => ({}));',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Mixed state management'))).toBe(
      true,
    );
  });
});
