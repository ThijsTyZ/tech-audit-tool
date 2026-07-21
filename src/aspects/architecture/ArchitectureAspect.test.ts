import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

import { ArchitectureAspect } from './ArchitectureAspect';
import { type AuditContext, type AiService } from '../../types';

describe('ArchitectureAspect', () => {
  const aspect = new ArchitectureAspect();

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

  it('should return score 0 if AI service is missing', async () => {
    const context = mockContext([], {});
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.summary).toContain('AI Service not available');
  });

  it('should use AI service to analyze architecture', async () => {
    // Mock files to trigger analysis
    const context = mockContext(
      ['package.json', 'src/index.ts', 'tsconfig.json'],
      {
        'package.json': '{}',
        'src/index.ts': '',
        'tsconfig.json': '{}',
      },
      mockAiService,
    );

    const aiResponse = JSON.stringify({
      score: 90,
      summary: 'Solid structure',
      issues: [],
    });

    (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

    const result = await aspect.run(context);
    expect(result.score).toBe(90);
    expect(result.summary).toBe('Solid structure');
    expect(mockAiService.generate).toHaveBeenCalled();
  });

  it('should handle AI service failure gracefully', async () => {
    const context = mockContext(['package.json'], { 'package.json': '{}' }, mockAiService);
    (mockAiService.generate as Mock).mockRejectedValue(new Error('AI Failed'));
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const result = await aspect.run(context);
    expect(result.score).toBe(0); // Aspect returns 0 on error
    expect(result.summary).toBe('AI Analysis Failed');
    consoleSpy.mockRestore();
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
        getChangedFiles: async () => ['src/index.ts'],
        getDiff: async () => makeFileDiff('src/index.ts', 2),
        readFile: async () => '',
        fileExists: async () => false,
        aiService: mockAiService,
        ...overrides,
      }) as unknown as AuditContext;

    it('includes the PR diff in the prompt', async () => {
      (mockAiService.generate as Mock).mockResolvedValue(
        JSON.stringify({ score: 90, summary: 'Fine', recommendations: [] }),
      );

      const context = mockPrContext();
      await aspect.run(context);

      const generateCall = (mockAiService.generate as Mock).mock.calls[0];
      if (!generateCall) {
        throw new Error('Expected generate to be called');
      }
      const prompt = generateCall[0] as string;

      expect(prompt).toContain('PULL REQUEST DIFF');
      expect(prompt).toContain('+line 0');
    });

    it('calls the AI service once per diff chunk and merges recommendations for large PRs', async () => {
      const bigDiff = [makeFileDiff('src/a.ts', 2000), makeFileDiff('src/b.ts', 2000)].join('\n');
      const context = mockPrContext({
        getChangedFiles: async () => ['src/a.ts', 'src/b.ts'],
        getDiff: async () => bigDiff,
      });

      (mockAiService.generate as Mock)
        .mockResolvedValueOnce(
          JSON.stringify({
            score: 90,
            summary: 'First chunk',
            architecturalStyle: 'Layered',
            recommendations: [],
          }),
        )
        .mockResolvedValueOnce(
          JSON.stringify({
            score: 50,
            summary: 'Second chunk',
            recommendations: [{ severity: 'high', message: 'God component', filePath: 'src/b.ts' }],
          }),
        );

      const result = await aspect.run(context);

      expect(mockAiService.generate).toHaveBeenCalledTimes(2);
      expect(result.score).toBe(70);
      expect(result.issues).toHaveLength(1);
      expect(result.details).toContain('Layered');
      expect(result.details).toContain('2 diff chunks');
    });

    it('does not chunk a small diff into more than one AI call', async () => {
      (mockAiService.generate as Mock).mockResolvedValue(
        JSON.stringify({ score: 100, summary: 'Good', recommendations: [] }),
      );

      const context = mockPrContext();
      await aspect.run(context);

      expect(mockAiService.generate).toHaveBeenCalledTimes(1);
    });
  });
});
