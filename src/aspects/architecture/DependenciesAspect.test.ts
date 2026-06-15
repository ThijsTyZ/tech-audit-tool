import { describe, it, expect } from 'vitest';

import { DependenciesAspect } from './DependenciesAspect';
import { type AuditContext } from '../../types';

describe('DependenciesAspect', () => {
  const aspect = new DependenciesAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
    commandOutputMap: Record<string, string> = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path] ?? files.includes(path)),
      execCommand: async (cmd: string) => {
        // If command output starts with ERROR:, simulate rejection with stdout
        if (commandOutputMap[cmd]?.startsWith('ERROR:')) {
          const output = commandOutputMap[cmd].replace('ERROR:', '');
          // Throw object with stdout property to mimic child_process error
          const error = new Error('Command failed');
          Object.assign(error, { stdout: output });
          throw error;
        }
        return commandOutputMap[cmd] ?? '';
      },
    }) as unknown as AuditContext;

  it('should return 0 score if package.json is missing', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.issues[0]?.message).toBe('Missing package.json');
  });

  it('should detect outdated dependencies (npm outdated)', async () => {
    const context = mockContext(
      ['package.json', 'package-lock.json', 'node_modules'],
      {
        'package.json': '{}',
        node_modules: 'dir',
      },
      {
        'npm audit --json': '{}',
        // Simulate error because outdated returns 1 if items found
        'npm outdated --json': `ERROR:${JSON.stringify({
          react: { current: '17.0.0', latest: '18.0.0', wanted: '18.0.0' },
        })}`,
      },
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('outdated packages'));
    expect(issue).toBeDefined();
    expect(issue?.details).toContain('react');
    expect(issue?.filePath).toBe('package.json');
  });

  it('should point the outdated packages issue at the dependency line in package.json', async () => {
    const packageJsonContent = `{
  "dependencies": {
    "react": "^17.0.0"
  }
}`;
    const context = mockContext(
      ['package.json', 'package-lock.json', 'node_modules'],
      {
        'package.json': packageJsonContent,
        node_modules: 'dir',
      },
      {
        'npm audit --json': '{}',
        'npm outdated --json': `ERROR:${JSON.stringify({
          react: { current: '17.0.0', latest: '18.0.0', wanted: '18.0.0' },
        })}`,
      },
    );

    const result = await aspect.run(context);
    const issue = result.issues.find((index) => index.message.includes('outdated packages'));
    expect(issue?.filePath).toBe('package.json');
    expect(issue?.line).toBe(3);
  });

  it('should detect audit vulnerabilities (npm audit)', async () => {
    const context = mockContext(
      ['package.json', 'package-lock.json', 'node_modules'],
      {
        'package.json': '{}',
        node_modules: 'dir',
      },
      {
        'npm outdated --json': '{}',
        // Simulate error because audit returns 1 if vulns found
        'npm audit --json': `ERROR:${JSON.stringify({
          metadata: {
            vulnerabilities: { high: 1, critical: 0, moderate: 0, low: 0, info: 0, total: 1 },
          },
        })}`,
      },
    );

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    const issue = result.issues.find((index) => index.message.includes('security vulnerabilities'));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe('high');
  });

  it('should return 100 score if no issues', async () => {
    const context = mockContext(
      ['package.json', 'package-lock.json', 'node_modules'],
      {
        'package.json': '{}',
        node_modules: 'dir',
      },
      {
        'npm outdated --json': '{}',
        'npm audit --json': JSON.stringify({
          metadata: {
            vulnerabilities: { high: 0, critical: 0, moderate: 0, low: 0, info: 0, total: 0 },
          },
        }),
      },
    );

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
  });
});
