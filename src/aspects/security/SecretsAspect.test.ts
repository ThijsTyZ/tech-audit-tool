import { describe, it, expect } from 'vitest';

import { SecretsAspect } from './SecretsAspect';
import { type AuditContext } from '../../types';

describe('SecretsAspect', () => {
  const aspect = new SecretsAspect();

  interface MockCommit {
    readonly hash: string;
    readonly patch: string;
  }

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    gitCommits: ReadonlyArray<MockCommit> = [],
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      execCommandWithArgs: async (_command: string, commandArguments: ReadonlyArray<string>) => {
        if (commandArguments[0] === 'log') {
          return gitCommits.map((commit) => commit.hash).join('\n');
        }
        if (commandArguments[0] === 'show') {
          return gitCommits.find((commit) => commit.hash === commandArguments[1])?.patch ?? '';
        }
        return '';
      },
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

  it('should detect a secret introduced and later removed in git history', async () => {
    const addCommitPatch = [
      'diff --git a/src/config.ts b/src/config.ts',
      'index e69de29..1234567 100644',
      '--- a/src/config.ts',
      '+++ b/src/config.ts',
      '@@ -0,0 +1,1 @@',
      '+const key = "AKIAIOSFODNN7EXAMPLE";',
    ].join('\n');
    const removeCommitPatch = [
      'diff --git a/src/config.ts b/src/config.ts',
      'index 1234567..e69de29 100644',
      '--- a/src/config.ts',
      '+++ b/src/config.ts',
      '@@ -1,1 +0,0 @@',
      '-const key = "AKIAIOSFODNN7EXAMPLE";',
    ].join('\n');

    const context = mockContext(['src/config.ts'], { 'src/config.ts': 'const x = 1;' }, [
      { hash: 'abcdef1234567890abcdef1234567890abcdef12', patch: addCommitPatch },
      { hash: '1111111111111111111111111111111111111111', patch: removeCommitPatch },
    ]);

    const result = await aspect.run(context);
    const historyIssue = result.issues.find((issue) => issue.message.includes('git history'));
    expect(historyIssue).toBeDefined();
    expect(historyIssue?.message).toContain('abcdef123456');
    expect(historyIssue?.filePath).toBe('src/config.ts');
    expect(historyIssue?.snippet).not.toContain('AKIAIOSFODNN7EXAMPLE');
    expect(historyIssue?.snippet).toContain('AKIA');
  });

  it('should not report history issues when there is nothing to scan', async () => {
    const context = mockContext(['src/config.ts'], { 'src/config.ts': 'const x = 1;' }, []);

    const result = await aspect.run(context);
    const historyIssue = result.issues.find((issue) => issue.message.includes('git history'));
    expect(historyIssue).toBeUndefined();
  });

  it('should never expose a secret prefix when the match straddles the 100-char snippet boundary', async () => {
    // The secret starts at index 90, so truncating the raw line to 100 chars before redacting
    // would leave its first 10 characters ("AKIAIOSFOD") visible in the snippet.
    const padding = 'x'.repeat(80);
    const patch = [
      'diff --git a/src/config.ts b/src/config.ts',
      'index e69de29..1234567 100644',
      '--- a/src/config.ts',
      '+++ b/src/config.ts',
      '@@ -0,0 +1,1 @@',
      `+const ${padding} = "AKIAIOSFODNN7EXAMPLE";`,
    ].join('\n');

    const context = mockContext(['src/config.ts'], { 'src/config.ts': 'const x = 1;' }, [
      { hash: 'abcdef1234567890abcdef1234567890abcdef12', patch },
    ]);

    const result = await aspect.run(context);
    const historyIssue = result.issues.find((issue) => issue.message.includes('git history'));
    expect(historyIssue).toBeDefined();
    expect(historyIssue?.snippet).not.toContain('AKIAIOSFOD');
  });

  it('should detect a high-entropy secret in git history that matches no known pattern', async () => {
    const patch = [
      'diff --git a/src/config.ts b/src/config.ts',
      'index e69de29..1234567 100644',
      '--- a/src/config.ts',
      '+++ b/src/config.ts',
      '@@ -0,0 +1,1 @@',
      '+const sessionSecret = "Zx9Qp2Lm8Kd3Rt6Vw1Yn4Bc7Hf0Ej5Sa";',
    ].join('\n');

    const context = mockContext(['src/config.ts'], { 'src/config.ts': 'const x = 1;' }, [
      { hash: 'abcdef1234567890abcdef1234567890abcdef12', patch },
    ]);

    const result = await aspect.run(context);
    const historyIssue = result.issues.find((issue) => issue.message.includes('High-Entropy'));
    expect(historyIssue).toBeDefined();
    expect(historyIssue?.snippet).not.toContain('Zx9Qp2Lm8Kd3Rt6Vw1Yn4Bc7Hf0Ej5Sa');
  });

  it('should not flag lockfile integrity hashes as high-entropy secrets', async () => {
    const patch = [
      'diff --git a/package-lock.json b/package-lock.json',
      'index e69de29..1234567 100644',
      '--- a/package-lock.json',
      '+++ b/package-lock.json',
      '@@ -0,0 +1,1 @@',
      '+    "integrity": "sha512-BpV5ADfW8bGvHqyGXofNMe6WjZ8HKvIubMhkzfKxCRE6q6LTsF4hqI4H4W9NkQ==",',
    ].join('\n');

    const context = mockContext(['package-lock.json'], { 'package-lock.json': '{}' }, [
      { hash: 'abcdef1234567890abcdef1234567890abcdef12', patch },
    ]);

    const result = await aspect.run(context);
    const historyIssue = result.issues.find((issue) => issue.message.includes('git history'));
    expect(historyIssue).toBeUndefined();
  });

  it('skips the git-history scan in PR mode so pre-existing findings do not swamp the score', async () => {
    const patch = [
      'diff --git a/src/config.ts b/src/config.ts',
      'index e69de29..1234567 100644',
      '--- a/src/config.ts',
      '+++ b/src/config.ts',
      '@@ -0,0 +1,1 @@',
      '+const key = "AKIAIOSFODNN7EXAMPLE";',
    ].join('\n');

    const context = {
      ...mockContext(['src/config.ts'], { 'src/config.ts': 'const x = 1;' }, [
        { hash: 'abcdef1234567890abcdef1234567890abcdef12', patch },
      ]),
      isPullRequestMode: true,
      getChangedFiles: async () => [],
      getDiff: async () => '',
    } as unknown as AuditContext;

    const result = await aspect.run(context);

    expect(result.issues.some((issue) => issue.message.includes('git history'))).toBe(false);
    expect(result.score).toBe(100);
    expect(result.details).toContain('Git-history scan skipped in PR mode');
  });
});
