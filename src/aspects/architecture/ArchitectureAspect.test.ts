import { describe, it, expect, vi, type Mock } from 'vitest';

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
});
