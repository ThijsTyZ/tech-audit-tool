import { describe, it, expect } from 'vitest';

import { SecretsAspect } from './SecretsAspect';
import { type AuditContext } from '../../types';

describe('SecretsAspect', () => {
  const aspect = new SecretsAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
    }) as unknown as AuditContext;

  it('should detect AWS keys', async () => {
    const context = mockContext(['src/config.ts'], {
      'src/config.ts': 'const key = "AKIAIOSFODNN7EXAMPLE";',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('AWS Access Key');
  });

  it('should detect generic API keys', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': 'const apiKey = "1234567890abcdef1234567890abcdef";',
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Generic API Key');
  });

  it('should detect unignored .env files', async () => {
    const context = mockContext(['.env', '.gitignore'], {
      '.env': 'SECRET=123',
      '.gitignore': 'node_modules', // .env NOT ignored
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((index) => index.message.includes('.env'))).toBe(true);
  });

  it('should ignore .env files if in .gitignore', async () => {
    const context = mockContext(['.env', '.gitignore'], {
      '.env': 'SECRET=123',
      '.gitignore': 'node_modules\n.env', // .env ignored
    });

    const result = await aspect.run(context);
    // Score might not be 100 if other checks run, but we check for specific issues
    const environmentIssues = result.issues.filter((index) => index.message.includes('.env'));
    expect(environmentIssues).toHaveLength(0);
  });

  it('should not scan files in gitignored directories for secrets', async () => {
    const context = mockContext(['audit-reports/report.html', 'src/config.ts', '.gitignore'], {
      'audit-reports/report.html': '<pre>AWSAccessKeyId=AKIAIOSFODNN7EXAMPLE</pre>',
      'src/config.ts': 'const x = 1;',
      '.gitignore': 'audit-reports/',
    });

    const result = await aspect.run(context);
    const secretIssues = result.issues.filter((issue) => issue.severity === 'critical');
    expect(secretIssues).toHaveLength(0);
  });

  it('should not scan gitignored files when paths are absolute (PR mode)', async () => {
    const projectRoot = '/test';
    const context: AuditContext = {
      projectRoot,
      files: [],
      isPullRequestMode: true,
      getChangedFiles: async () => [
        `${projectRoot}/audit-reports/report.html`,
        `${projectRoot}/src/config.ts`,
      ],
      getDiff: async () => '',
      readFile: async (filePath: string) => {
        const map: Record<string, string> = {
          [`${projectRoot}/audit-reports/report.html`]:
            '<pre>AWSAccessKeyId=AKIAIOSFODNN7EXAMPLE</pre>',
          [`${projectRoot}/src/config.ts`]: 'const x = 1;',
          '.gitignore': 'audit-reports/',
        };
        return map[filePath] ?? '';
      },
      fileExists: async (filePath: string) => filePath === '.gitignore',
    } as unknown as AuditContext;

    const result = await aspect.run(context);
    const secretIssues = result.issues.filter((issue) => issue.severity === 'critical');
    expect(secretIssues).toHaveLength(0);
  });
});
