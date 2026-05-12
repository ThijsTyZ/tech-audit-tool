import { describe, it, expect } from 'vitest';

import { AiCodeQualityAspect } from './AiCodeQualityAspect';
import { type AuditContext } from '../../types';

describe('AiCodeQualityAspect', () => {
  const aspect = new AiCodeQualityAspect();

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
    const context = mockContext(['src/app.ts'], {
      'src/app.ts': 'const greeting = "hello";\nexport function greet() { return greeting; }',
    });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should detect prompt injection risk', async () => {
    // eslint-disable-next-line no-template-curly-in-string
    const aiSource = 'const prompt = `You are a helpful assistant. User says: ${userInput}`;';
    const context = mockContext(['src/ai.ts'], {
      'src/ai.ts': aiSource,
    });
    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues.some((issue) => issue.message.includes('Prompt injection'))).toBe(true);
  });

  it('should detect unsanitized AI output rendering', async () => {
    const context = mockContext(['src/component.tsx'], {
      'src/component.tsx': 'element.innerHTML = aiResponse;',
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('AI output rendered'))).toBe(true);
  });

  it('should detect excessive inline comments', async () => {
    const context = mockContext(['src/code.ts'], {
      'src/code.ts': [
        '// This function handles the user login',
        '// It takes a username and password',
        '// And returns a boolean indicating success',
        '// It also logs the attempt',
        '// And updates the last login time',
        'function login(user: string, pass: string) { return true; }',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Excessive inline comments'))).toBe(
      true,
    );
  });

  it('should not flag fewer than 5 consecutive comments', async () => {
    const context = mockContext(['src/code.ts'], {
      'src/code.ts': [
        '// Comment one',
        '// Comment two',
        '// Comment three',
        'function doWork() { return 42; }',
      ].join('\n'),
    });
    const result = await aspect.run(context);
    expect(result.issues.some((issue) => issue.message.includes('Excessive inline comments'))).toBe(
      false,
    );
  });
});
