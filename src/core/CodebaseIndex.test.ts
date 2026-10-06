import { describe, expect, it } from 'vitest';

import { buildCodebaseIndex, type CodebaseIndex, type ModuleFacts } from './CodebaseIndex';
import { type AuditContext } from '../types';
import { buildProjectGraph } from '../utils/projectGraph';

function createContext(fileContents: Readonly<Record<string, string>>): AuditContext {
  const context = {
    projectRoot: '/project',
    files: Object.keys(fileContents),
    isPullRequestMode: false,
    config: {},
    readFile: async (filePath: string): Promise<string> => {
      const content = fileContents[filePath];
      if (content === undefined) throw new Error(`missing ${filePath}`);
      return content;
    },
    fileExists: async (filePath: string): Promise<boolean> => filePath in fileContents,
    getChangedFiles: async (): Promise<ReadonlyArray<string>> => [],
    getDiff: async (): Promise<string> => '',
  } as unknown as AuditContext;
  return {
    ...context,
    getProjectGraph: async () => buildProjectGraph(context),
  };
}

function getModule(index: CodebaseIndex, filePath: string): ModuleFacts {
  const module = index.modules.find((entry) => entry.filePath === filePath);
  if (module === undefined) throw new Error(`module ${filePath} not indexed`);
  return module;
}

/** Components/modules that call APIs without handling failures. */
const unhandledFixture: Readonly<Record<string, string>> = {
  'src/components/UserList.tsx': `
import { useEffect, useState } from 'react';

export function UserList() {
  const [users, setUsers] = useState([]);
  useEffect(() => {
    fetch('/api/users').then((response) => response.json()).then(setUsers);
  }, []);
  return <ul>{users.map((user) => <li>{user}</li>)}</ul>;
}
`,
  'src/components/ProfileCard.tsx': `
import { useQuery } from '@tanstack/react-query';

export const ProfileCard = () => {
  const { data } = useQuery({ queryKey: ['profile'], queryFn: loadProfile });
  return <div>{data?.name}</div>;
};
`,
  'src/api/orders.ts': `
import axios from 'axios';

export async function loadOrders() {
  const response = await axios.get('/api/orders');
  return response.data;
}
`,
};

/** The same kinds of calls, each with its failure handled. */
const handledFixture: Readonly<Record<string, string>> = {
  'src/components/SafeList.tsx': `
export function SafeList() {
  async function load() {
    try {
      const response = await fetch('/api/users');
      return await response.json();
    } catch (error) {
      return [];
    }
  }
  return <button onClick={load}>Load</button>;
}
`,
  'src/components/OrdersPanel.tsx': `
import { useQuery } from '@tanstack/react-query';

export const OrdersPanel = () => {
  const { data, isError } = useQuery({ queryKey: ['orders'], queryFn: loadOrders });
  if (isError) return <p>Failed</p>;
  return <div>{data}</div>;
};
`,
  'src/components/Stats.tsx': `
import useSWR from 'swr';

export function Stats() {
  const stats = useSWR('/api/stats');
  return <p>{stats.error ? 'Error' : stats.data}</p>;
}
`,
  'src/api/client.ts': `
import axios from 'axios';

export function loadInvoices() {
  return axios.get('/api/invoices').catch(() => ({ data: [] }));
}

export function loadReports() {
  return window.fetch('/api/reports').then((response) => response.json(), () => []);
}
`,
};

describe('buildCodebaseIndex', () => {
  it('flags API calls whose failures are not handled', async () => {
    const index = await buildCodebaseIndex(createContext(unhandledFixture));

    const userList = getModule(index, 'src/components/UserList.tsx');
    expect(userList.components).toEqual(['UserList']);
    expect(userList.apiCalls).toEqual([
      { callee: 'fetch', line: 7, isErrorHandled: false, enclosingFunction: 'UserList' },
    ]);

    const profileCard = getModule(index, 'src/components/ProfileCard.tsx');
    expect(profileCard.components).toEqual(['ProfileCard']);
    expect(profileCard.apiCalls).toMatchObject([{ callee: 'useQuery', isErrorHandled: false }]);

    const orders = getModule(index, 'src/api/orders.ts');
    expect(orders.components).toEqual([]);
    expect(orders.apiCalls).toMatchObject([
      { callee: 'axios.get', isErrorHandled: false, enclosingFunction: 'loadOrders' },
    ]);
  });

  it('recognizes try/catch, .catch, two-argument then, and hook error state as handled', async () => {
    const index = await buildCodebaseIndex(createContext(handledFixture));

    const allCalls = index.modules.flatMap((module) => module.apiCalls);
    expect(
      allCalls.map((call) => call.callee).toSorted((left, right) => left.localeCompare(right)),
    ).toEqual(['axios.get', 'fetch', 'fetch', 'useQuery', 'useSWR']);
    expect(allCalls.every((call) => call.isErrorHandled)).toBe(true);
  });

  it('does not treat a try block in an outer function as handling a call in a callback', async () => {
    const index = await buildCodebaseIndex(
      createContext({
        'src/poller.ts': `
export function startPolling() {
  try {
    setInterval(() => {
      fetch('/api/ping');
    }, 1000);
  } catch {
    // setup errors only
  }
}
`,
      }),
    );

    expect(getModule(index, 'src/poller.ts').apiCalls).toMatchObject([
      { callee: 'fetch', isErrorHandled: false },
    ]);
  });

  it('only credits a surrounding try/catch when the call is awaited', async () => {
    const index = await buildCodebaseIndex(
      createContext({
        'src/sync.ts': `
export async function fireAndForget() {
  try {
    fetch('/api/ping');
  } catch {
    // never sees the rejection
  }
}

export async function loadAll() {
  try {
    return await Promise.all([fetch('/api/a'), axios.get('/api/b').then((response) => response)]);
  } catch {
    return [];
  }
}
`,
      }),
    );

    expect(getModule(index, 'src/sync.ts').apiCalls).toMatchObject([
      { callee: 'fetch', enclosingFunction: 'fireAndForget', isErrorHandled: false },
      { callee: 'fetch', enclosingFunction: 'loadAll', isErrorHandled: true },
      { callee: 'axios.get', enclosingFunction: 'loadAll', isErrorHandled: true },
    ]);
  });

  it('does not treat reading onError from a hook result as handling', async () => {
    const index = await buildCodebaseIndex(
      createContext({
        'src/Save.tsx': `
import { useMutation } from '@tanstack/react-query';

export function Save() {
  const { mutate, onError } = useMutation({ mutationFn: save });
  return <button onClick={() => mutate()}>{String(onError)}</button>;
}
`,
      }),
    );

    expect(getModule(index, 'src/Save.tsx').apiCalls).toMatchObject([
      { callee: 'useMutation', isErrorHandled: false },
    ]);
  });

  it('does not list tsconfig path aliases resolved to project files as packages', async () => {
    const index = await buildCodebaseIndex(
      createContext({
        'tsconfig.json': JSON.stringify({
          compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } },
        }),
        'src/utils/format.ts': 'export const format = 1;',
        'src/app.ts':
          "import { format } from '@/utils/format';\nimport React from 'react';\nexport const app = format;",
      }),
    );

    const app = getModule(index, 'src/app.ts');
    expect(app.internalImports).toEqual(['src/utils/format.ts']);
    expect(app.packageImports).toEqual(['react']);
  });

  it('answers structural questions: dependents, unused exports, hooks, and cycles', async () => {
    const index = await buildCodebaseIndex(
      createContext({
        'src/a.ts': "import { b } from './b';\nexport const a = b;\nexport const unusedA = 1;",
        'src/b.ts': "import { a } from './a';\nexport const b = 2;\nexport const bHelper = a;",
        'src/hooks/useCounter.ts':
          "import { useState } from 'react';\nexport function useCounter() {\n  return useState(0);\n}",
        'src/app.ts':
          "import { useCounter } from './hooks/useCounter';\nexport const app = useCounter;",
      }),
    );

    const moduleA = getModule(index, 'src/a.ts');
    expect(moduleA.importedBy).toEqual(['src/b.ts']);
    expect(moduleA.internalImports).toEqual(['src/b.ts']);
    expect(moduleA.unusedExports).toEqual(['unusedA']);

    const hookModule = getModule(index, 'src/hooks/useCounter.ts');
    expect(hookModule.hooks).toEqual(['useCounter']);
    expect(hookModule.packageImports).toEqual(['react']);
    expect(hookModule.importedBy).toEqual(['src/app.ts']);
    expect(hookModule.unusedExports).toEqual([]);

    expect(index.circularDependencies.some((cycle) => cycle.includes('src/a.ts'))).toBe(true);
  });

  it('does not report plain PascalCase functions without JSX as components', async () => {
    const index = await buildCodebaseIndex(
      createContext({
        'src/models.ts': 'export function CreateUser(name: string) {\n  return { name };\n}',
      }),
    );

    expect(getModule(index, 'src/models.ts').components).toEqual([]);
  });
});
