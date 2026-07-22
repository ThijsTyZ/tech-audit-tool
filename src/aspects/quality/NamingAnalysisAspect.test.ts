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

  describe('JSON robustness (integration)', () => {
    it('should successfully parse and use the shared parser for complex responses', async () => {
      // Integration test to ensure the aspect correctly uses the parser
      const aiResponse = `{
  "score": 75,
  "summary": "OK",
  "issues": [
    {"name": "a", "reason": "bad", "location": "file.ts:1", "improvement": "better", "severity": "low"}
  ]
}`;

      (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

      const context = mockContext(
        ['src/test.ts'],
        { 'src/test.ts': 'const a = 1;' },
        mockAiService,
      );

      const result = await aspect.run(context);

      expect(result.score).toBe(75);
      expect(result.issues).toHaveLength(1);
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

  describe('pull request mode (diff-based context)', () => {
    function makeFileDiff(filePath: string, bodyLines: number): string {
      const lines = Array.from({ length: bodyLines }, (_, index) => `+line ${index.toString()}`);
      return [
        `diff --git a/${filePath} b/${filePath}`,
        `--- a/${filePath}`,
        `+++ b/${filePath}`,
        `@@ -1,1 +1,${(bodyLines + 1).toString()} @@`,
        ...lines,
      ].join('\n');
    }

    const mockPrContext = (overrides: Partial<AuditContext> = {}): AuditContext =>
      ({
        projectRoot: '/test',
        files: [],
        isPullRequestMode: true,
        getChangedFiles: async () => ['src/changed.ts'],
        getDiff: async () => makeFileDiff('src/changed.ts', 2),
        readFile: async () => '',
        fileExists: async () => false,
        aiService: mockAiService,
        ...overrides,
      }) as unknown as AuditContext;

    it('sends the PR diff for changed source files instead of whole-file content', async () => {
      (mockAiService.generate as Mock).mockResolvedValue(
        JSON.stringify({ score: 100, summary: 'Good names', issues: [] }),
      );

      const context = mockPrContext();
      await aspect.run(context);

      const generateCall = (mockAiService.generate as Mock).mock.calls[0];
      if (!generateCall) {
        throw new Error('Expected generate to be called');
      }
      const prompt = generateCall[0] as string;

      expect(prompt).toContain('src/changed.ts');
      expect(prompt).toContain('+line 0');
    });

    it('returns score 100 with no AI call when there are no changed source files', async () => {
      const context = mockPrContext({ getChangedFiles: async () => ['README.md'] });

      const result = await aspect.run(context);

      expect(result.score).toBe(100);
      expect(result.summary).toContain('No naming changes found');
      expect(mockAiService.generate).not.toHaveBeenCalled();
    });

    it('calls the AI service once per diff chunk and averages the scores for large PRs', async () => {
      const bigDiff = [makeFileDiff('src/a.ts', 2000), makeFileDiff('src/b.ts', 2000)].join('\n');
      const context = mockPrContext({
        getChangedFiles: async () => ['src/a.ts', 'src/b.ts'],
        getDiff: async () => bigDiff,
      });

      (mockAiService.generate as Mock)
        .mockResolvedValueOnce(JSON.stringify({ score: 90, summary: 'Chunk 1 fine', issues: [] }))
        .mockResolvedValueOnce(
          JSON.stringify({
            score: 50,
            summary: 'Chunk 2 has issues',
            issues: [
              {
                name: 'x',
                severity: 'high',
                reason: 'Too vague',
                improvement: 'count',
                filePath: 'src/b.ts',
              },
            ],
          }),
        );

      const result = await aspect.run(context);

      expect(mockAiService.generate).toHaveBeenCalledTimes(2);
      expect(result.score).toBe(70);
      expect(result.issues).toHaveLength(1);
      expect(result.details).toContain('2 diff chunks');
    });
  });
});
