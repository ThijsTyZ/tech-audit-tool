import { describe, it, expect, vi, type Mock } from 'vitest';

import { NamingAnalysisAspect } from './NamingAnalysisAspect';
import { type AuditContext, type AiService } from '../../types';

describe('NamingAnalysisAspect', () => {
  const aspect = new NamingAnalysisAspect();

  const mockAiService = {
    generate: vi.fn(),
  } as unknown as AiService;

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
    aiService?: AiService,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      aiService,
    }) as unknown as AuditContext;

  it('should return score 0 if AI service is missing', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.summary).toContain('AI Service not available');
  });

  it('should return score 100 if no source files found', async () => {
    const context = mockContext(['README.md'], { 'README.md': '# Test' }, mockAiService);
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('No source code found');
  });

  it('should handle valid AI response with naming issues', async () => {
    const context = mockContext(
      ['src/index.ts'],
      {
        'src/index.ts': 'const data = 123;',
      },
      mockAiService,
    );

    const aiResponse = JSON.stringify({
      score: 75,
      summary: 'Some naming issues found',
      issues: [
        {
          name: 'data',
          severity: 'medium',
          reason: 'Too generic, does not describe what the data represents',
          improvement: 'userCount',
          location: 'src/index.ts',
        },
      ],
    });

    (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

    const result = await aspect.run(context);
    expect(result.score).toBe(75);
    expect(result.summary).toBe('Some naming issues found');
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Poor Naming: data');
  });

  it('should handle AI response with markdown code fences', async () => {
    const context = mockContext(
      ['src/test.ts'],
      { 'src/test.ts': 'function foo() {}' },
      mockAiService,
    );

    const aiResponse = '```json\n{"score": 80, "summary": "Good", "issues": []}\n```';
    (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

    const result = await aspect.run(context);
    expect(result.score).toBe(80);
    expect(result.summary).toBe('Good');
  });

  it('should auto-repair truncated JSON with missing closing braces', async () => {
    const context = mockContext(['src/test.ts'], { 'src/test.ts': 'const x = 1;' }, mockAiService);

    // Truncated JSON: has some closing braces but missing the final ones
    // This simulates a response that was cut off mid-stream
    const truncatedResponse = '{"score": 90, "summary": "Good", "issues": [{"name": "foo"}';
    (mockAiService.generate as Mock).mockResolvedValue(truncatedResponse);

    const consoleWarnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const result = await aspect.run(context);
    expect(consoleWarnSpy).toHaveBeenCalledWith(
      'Truncated JSON detected from AI, attempting auto-repair...',
    );
    expect(result.score).toBe(90);
    expect(result.summary).toBe('Good');
    expect(result.issues).toHaveLength(1);

    consoleWarnSpy.mockRestore();
  });

  it('should fail fast on malformed JSON with excess closing brackets', async () => {
    const context = mockContext(['src/test.ts'], { 'src/test.ts': 'const x = 1;' }, mockAiService);

    // Malformed JSON with excess closing bracket
    const malformedResponse = '{"score": 90, "issues": []]}';
    (mockAiService.generate as Mock).mockResolvedValue(malformedResponse);

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.summary).toBe('AI Analysis Failed');
    expect(result.details).toContain('Malformed JSON from AI: excess closing brackets/braces');
  });

  it('should fail fast on malformed JSON with excess closing braces', async () => {
    const context = mockContext(['src/test.ts'], { 'src/test.ts': 'const x = 1;' }, mockAiService);

    // Malformed JSON with excess closing brace
    const malformedResponse = '{"score": 90, "issues": []}}';
    (mockAiService.generate as Mock).mockResolvedValue(malformedResponse);

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.summary).toBe('AI Analysis Failed');
    expect(result.details).toContain('Malformed JSON from AI: excess closing brackets/braces');
  });

  it('should include bracket/brace counts in error message for excess closing characters', async () => {
    const context = mockContext(['src/test.ts'], { 'src/test.ts': 'const x = 1;' }, mockAiService);

    // Malformed JSON with excess closing brace
    const malformedResponse = '{"score": 90}}';
    (mockAiService.generate as Mock).mockResolvedValue(malformedResponse);

    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await aspect.run(context);
    expect(result.details).toContain('open brackets:');
    expect(result.details).toContain('close brackets:');
    expect(result.details).toContain('open braces:');
    expect(result.details).toContain('close braces:');

    consoleErrorSpy.mockRestore();
  });

  it('should handle AI service failure gracefully', async () => {
    const context = mockContext(['src/test.ts'], { 'src/test.ts': 'const x = 1;' }, mockAiService);

    (mockAiService.generate as Mock).mockRejectedValue(new Error('AI service unavailable'));
    const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.summary).toBe('AI Analysis Failed');

    consoleErrorSpy.mockRestore();
  });

  it('should handle response with no JSON found', async () => {
    const context = mockContext(['src/test.ts'], { 'src/test.ts': 'const x = 1;' }, mockAiService);

    const invalidResponse = 'This is not JSON at all';
    (mockAiService.generate as Mock).mockResolvedValue(invalidResponse);

    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.summary).toBe('AI Analysis Failed');
    expect(result.details).toContain('No JSON found in AI response');
  });
});
