import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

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

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('configuration and setup', () => {
    it('should return score 0 if AI service is missing', async () => {
      const context = mockContext(['src/test.ts'], { 'src/test.ts': 'const x = 1;' });
      const result = await aspect.run(context);
      expect(result.score).toBe(0);
      expect(result.summary).toContain('AI Service not available');
    });

    it('should return score 100 if no source files are found', async () => {
      const context = mockContext([], {}, mockAiService);
      const result = await aspect.run(context);
      expect(result.score).toBe(100);
      expect(result.summary).toContain('No source code found');
    });

    it('should only analyze source files in src directory', async () => {
      const aiResponse = JSON.stringify({
        score: 100,
        summary: 'Perfect',
        issues: [],
      });

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/code.ts', 'node_modules/lib.ts', 'test/code.test.ts'],
        {
          'src/code.ts': 'const goodName = 1;',
          'node_modules/lib.ts': 'const x = 1;',
          'test/code.test.ts': 'const y = 2;',
        },
        mockAiService,
      );

      await aspect.run(context);

      const generateCall = (mockAiService.generate as Mock).mock.calls[0];
      if (!generateCall) {
        throw new Error('Expected generate to be called');
      }
      const prompt = generateCall[0] as string;

      expect(prompt).toContain('src/code.ts');
      expect(prompt).not.toContain('node_modules/lib.ts');
      expect(prompt).not.toContain('test/code.test.ts');
    });
  });

  describe('valid JSON parsing', () => {
    it('should successfully parse clean JSON response', async () => {
      const aiResponse = JSON.stringify({
        score: 85,
        summary: 'Good naming overall',
        issues: [
          {
            name: 'x',
            severity: 'high',
            reason: 'Too vague',
            improvement: 'userCount',
            location: 'src/test.ts',
          },
        ],
      });

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/test.ts'],
        {
          'src/test.ts': 'const x = 1;',
        },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(result.score).toBe(85);
      expect(result.summary).toBe('Good naming overall');
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toBe('Poor Naming: x');
      expect(result.issues[0]?.severity).toBe('high');
      expect(mockAiService.generate).toHaveBeenCalled();
    });

    it('should strip markdown code fences with json language tag', async () => {
      const aiResponse = `\`\`\`json
{
  "score": 90,
  "summary": "Excellent naming",
  "issues": []
}
\`\`\``;

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const userName = "test";' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(result.score).toBe(90);
      expect(result.summary).toBe('Excellent naming');
      expect(result.issues).toHaveLength(0);
    });

    it('should strip markdown code fences without language tag', async () => {
      const aiResponse = `\`\`\`
{
  "score": 75,
  "summary": "Decent naming",
  "issues": []
}
\`\`\``;

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const userName = "test";' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(result.score).toBe(75);
      expect(result.summary).toBe('Decent naming');
    });

    it('should extract JSON from response with extra text before and after', async () => {
      const aiResponse = `Here is the analysis:

{
  "score": 80,
  "summary": "Good names",
  "issues": [
    {
      "name": "tmp",
      "severity": "medium",
      "reason": "Abbreviation",
      "improvement": "temporary",
      "location": "src/utils.ts"
    }
  ]
}

Hope this helps!`;

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/utils.ts'],
        { 'src/utils.ts': 'const tmp = {};' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(result.score).toBe(80);
      expect(result.summary).toBe('Good names');
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toBe('Poor Naming: tmp');
    });

    it('should handle response with nested objects correctly', async () => {
      const aiResponse = `Some text before
{
  "score": 95,
  "summary": "Excellent",
  "issues": [],
  "metadata": {
    "nested": {
      "value": "test"
    }
  }
}
Some text after`;

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const userName = "test";' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(result.score).toBe(95);
      expect(result.summary).toBe('Excellent');
    });

    it('should use default values when optional fields are missing', async () => {
      const aiResponse = JSON.stringify({
        score: 88,
        issues: [
          {
            name: 'err',
            reason: 'Abbreviation',
            improvement: 'error',
            location: 'src/test.ts',
          },
        ],
      });

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const err = new Error();' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(result.score).toBe(88);
      expect(result.summary).toBe('Naming Analysis Complete'); // Default summary
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.severity).toBe('medium'); // Default severity
    });
  });

  describe('JSON robustness and repair', () => {
    it('should handle trailing commas in JSON', async () => {
      const aiResponse = `{
  "score": 70,
  "summary": "Some issues",
  "issues": [
    {
      "name": "data",
      "severity": "low",
      "reason": "Too generic",
      "improvement": "userData",
      "location": "src/test.ts",
    },
  ],
}`;

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const data = {};' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(result.score).toBe(70);
      expect(result.summary).toBe('Some issues');
      expect(result.issues).toHaveLength(1);
    });

    it('should auto-repair truncated JSON with missing closing brackets', async () => {
      // Truncate in a way that triggers "Unexpected end of JSON input" but has at least one closing brace
      const aiResponse = `{
  "score": 65,
  "summary": "Needs improvement",
  "issues": [
    {
      "name": "val",
      "severity": "high",
      "reason": "Abbreviation",
      "improvement": "value",
      "location": "src/test.ts"
    }
`; // Ends after closing brace of inner object, missing ] and }

      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const val = 42;' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Truncated JSON detected'));
      expect(result.score).toBe(65);
      expect(result.summary).toBe('Needs improvement');
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toBe('Poor Naming: val');

      consoleSpy.mockRestore();
    });

    it('should auto-repair truncated JSON with missing closing braces', async () => {
      // Truncate in a way that triggers "Unexpected end of JSON input"
      const aiResponse = `{
  "score": 60,
  "summary": "Many issues",
  "issues": [
    {
      "name": "idx",
      "severity": "critical",
      "reason": "Forbidden abbreviation"
    }
`; // Ends after closing brace of inner object, but missing closing stuff for issues and root object?
      // Wait, if I close the object }, then `jsonEnd` will find it.
      // `JSON.parse` will read `{"issues": [{"name": "idx", ...}]`.
      // It expects `,` or `]`. So it fails appropriately.

      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/loop.ts'],
        { 'src/loop.ts': 'for (let idx = 0; idx < 10; idx++) {}' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(consoleSpy).toHaveBeenCalledWith(expect.stringContaining('Truncated JSON detected'));
      expect(result.score).toBe(60);
      expect(result.summary).toBe('Many issues');
      expect(result.issues).toHaveLength(1);
      // The issue object is successfully parsed because we closed it in test input
      expect(result.issues[0]?.severity).toBe('critical');

      consoleSpy.mockRestore();
    });
  });

  describe('error handling', () => {
    it('should handle AI service failure gracefully', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      (mockAiService.generate as Mock).mockRejectedValue(new Error('AI Failed'));

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const x = 1;' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(result.score).toBe(0);
      expect(result.summary).toBe('AI Analysis Failed');
      expect(result.details).toContain('AI Failed');

      consoleSpy.mockRestore();
    });

    it('should handle invalid JSON gracefully', async () => {
      const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      const aiResponse = 'This is not valid JSON at all';

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const x = 1;' },
        mockAiService,
      );

      const result = await aspect.run(context);
      expect(result.score).toBe(0);
      expect(result.summary).toBe('AI Analysis Failed');
      expect(result.details).toContain('No JSON found in AI response');

      consoleSpy.mockRestore();
    });
  });
});
