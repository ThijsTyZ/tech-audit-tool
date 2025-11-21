import { describe, it, expect, vi } from 'vitest';
import { SecretsAspect } from '../SecretsAspect';
import { AuditContext } from '../../types';

describe('SecretsAspect', () => {
  const aspect = new SecretsAspect();

  const mockContext = (files: string[], fileContentMap: Record<string, string>): AuditContext => ({
    projectRoot: '/test',
    files,
    readFile: async (path: string) => fileContentMap[path] || '',
    fileExists: async (path: string) => !!fileContentMap[path],
  } as any);

  it('should detect AWS keys', async () => {
    const context = mockContext(['src/config.ts'], {
      'src/config.ts': 'const key = "AKIAIOSFODNN7EXAMPLE";'
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].message).toContain('AWS Access Key');
  });

  it('should detect generic API keys', async () => {
    const context = mockContext(['src/api.ts'], {
      'src/api.ts': 'const apiKey = "1234567890abcdef1234567890abcdef";'
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0].message).toContain('Generic API Key');
  });

  it('should detect unignored .env files', async () => {
    const context = mockContext(['.env', '.gitignore'], {
      '.env': 'SECRET=123',
      '.gitignore': 'node_modules' // .env NOT ignored
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some(i => i.message.includes('.env'))).toBe(true);
  });

  it('should ignore .env files if in .gitignore', async () => {
    const context = mockContext(['.env', '.gitignore'], {
      '.env': 'SECRET=123',
      '.gitignore': 'node_modules\n.env' // .env ignored
    });

    const result = await aspect.run(context);
    // Score might not be 100 if other checks run, but we check for specific issues
    const envIssues = result.issues.filter(i => i.message.includes('.env'));
    expect(envIssues).toHaveLength(0);
  });
});
