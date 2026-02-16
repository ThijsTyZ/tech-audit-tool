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

    it('should repair truncated JSON with nested array of objects (LIFO order)', async () => {
      // Truncated mid-array: {"score": 80, "summary": "Good", "issues": [{"name": "x"}
      // The inner object is complete but array and outer object are not closed
      // Should append: ]} (LIFO: close array, then outer object)
      const truncatedJson = `{
  "score": 80,
  "summary": "Good",
  "issues": [
    {
      "name": "badVar",
      "reason": "unclear",
      "location": "test.ts:1",
      "improvement": "betterVarName",
      "severity": "low"
    }`;

      (mockAiService.generate as Mock).mockResolvedValue(truncatedJson);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const badVar = 1;' },
        mockAiService,
      );

      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const result = await aspect.run(context);
      consoleSpy.mockRestore();

      // Should successfully repair and parse (or parse directly if valid)
      expect(result.score).toBe(80);
      expect(result.summary).toBe('Good');
      expect(result.issues).toHaveLength(1);
    });

    it('should repair deeply nested structures in correct LIFO order', async () => {
      // Complex nesting: {"metadata": {"items": [{"nested": {...}}
      // Multiple levels deep - should close in LIFO: }]}} (object, array, object, object)
      const truncatedJson = `{
  "score": 90,
  "summary": "Excellent",
  "issues": [],
  "metadata": {
    "items": [
      {
        "id": 1,
        "nested": {
          "value": "test"
        }
      }`;

      (mockAiService.generate as Mock).mockResolvedValue(truncatedJson);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const good = 1;' },
        mockAiService,
      );

      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const result = await aspect.run(context);
      consoleSpy.mockRestore();

      expect(result.score).toBe(90);
      expect(result.summary).toBe('Excellent');
      expect(result.issues).toHaveLength(0);
    });

    it('should repair multiple nested levels correctly', async () => {
      // Object -> Object -> Array -> Object: {...{"tags": [{"tag": "x"}...
      // Should close in LIFO: ]}} (array, then two objects)
      const truncatedJson = `{
  "score": 75,
  "summary": "OK",
  "issues": [
    {"name": "a", "reason": "bad", "location": "file.ts:1", "improvement": "better", "severity": "low"}
  ],
  "metadata": {
    "tags": [
      {
        "tag": "important"
      }`;

      (mockAiService.generate as Mock).mockResolvedValue(truncatedJson);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const a = 1;' },
        mockAiService,
      );

      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const result = await aspect.run(context);
      consoleSpy.mockRestore();

      expect(result.score).toBe(75);
      expect(result.summary).toBe('OK');
      expect(result.issues).toHaveLength(1);
    });

    it('should handle truncation with trailing comma correctly', async () => {
      // Truncated after a complete item with comma - should truncate at comma then close structures
      const truncatedJson = `{
  "score": 85,
  "summary": "Good",
  "issues": [
    {"name": "x", "reason": "bad", "location": "file.ts:1", "improvement": "better", "severity": "low"},`;

      (mockAiService.generate as Mock).mockResolvedValue(truncatedJson);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const x = 1;' },
        mockAiService,
      );

      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const result = await aspect.run(context);
      consoleSpy.mockRestore();

      expect(result.score).toBe(85);
      expect(result.issues).toHaveLength(1);
      expect(result.issues[0]?.message).toContain('Poor Naming: x');
    });

    it('should handle array-object-array nesting correctly', async () => {
      // Nested: Array -> Object -> Array: [{"list": [...]
      // Should close in LIFO: ]}} when truncated after inner array starts
      const truncatedJson = `{
  "score": 95,
  "summary": "Great",
  "issues": [],
  "extra": {
    "list": [
      {
        "items": [
          {"value": 1}
        ]
      }`;

      (mockAiService.generate as Mock).mockResolvedValue(truncatedJson);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const great = 1;' },
        mockAiService,
      );

      const consoleSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const result = await aspect.run(context);
      consoleSpy.mockRestore();

      expect(result.score).toBe(95);
      expect(result.summary).toBe('Great');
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
