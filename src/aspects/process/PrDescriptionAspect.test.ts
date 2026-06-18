import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest';

import { PrDescriptionAspect } from './PrDescriptionAspect';
import { type AuditContext, type AiService } from '../../types';

describe('PrDescriptionAspect', () => {
  const aspect = new PrDescriptionAspect();

  const mockAiService = {
    generate: vi.fn(),
  } as unknown as AiService;

  const mockContext = (overrides: Partial<AuditContext> = {}): AuditContext =>
    ({
      projectRoot: '/test',
      files: [],
      isPullRequestMode: true,
      pullRequestTitle: 'Add user authentication',
      pullRequestDescription: 'Implements JWT-based login and session handling.',
      getChangedFiles: async () => ['src/auth.ts'],
      getDiff: async () => '+ added auth code',
      readFile: async () => '',
      fileExists: async () => false,
      aiService: mockAiService,
      ...overrides,
    }) as unknown as AuditContext;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('should return score 0 if AI service is missing', async () => {
    const context = mockContext({ aiService: undefined });
    const result = await aspect.run(context);
    expect(result.score).toBe(0);
    expect(result.summary).toContain('AI Service not available');
    expect(result.issues).toHaveLength(0);
  });

  it('should return a neutral result when not in pull request mode', async () => {
    const context = mockContext({ isPullRequestMode: false });
    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('Not applicable');
    expect(result.issues).toHaveLength(0);
    expect(mockAiService.generate).not.toHaveBeenCalled();
  });

  it('should parse a valid AI response and map issues', async () => {
    const aiResponse = JSON.stringify({
      score: 40,
      summary: 'Title is too vague',
      issues: [
        {
          severity: 'high',
          message: 'Generic title',
          details: 'The title "Update" does not describe the changes.',
          recommendation: 'Use a specific title describing the feature.',
        },
      ],
    });
    (mockAiService.generate as Mock).mockResolvedValue(aiResponse);

    const context = mockContext({ pullRequestTitle: 'Update' });
    const result = await aspect.run(context);

    expect(result.score).toBe(40);
    expect(result.summary).toBe('Title is too vague');
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.severity).toBe('high');
    expect(result.issues[0]?.message).toBe('Generic title');
    expect(result.issues[0]?.recommendation).toContain('specific title');
  });

  it('should include the title, description, and diff in the prompt', async () => {
    (mockAiService.generate as Mock).mockResolvedValue(
      JSON.stringify({ score: 100, summary: 'Good', issues: [] }),
    );

    const context = mockContext();
    await aspect.run(context);

    const generateCall = (mockAiService.generate as Mock).mock.calls[0];
    if (!generateCall) {
      throw new Error('Expected generate to be called');
    }
    const prompt = generateCall[0] as string;

    expect(prompt).toContain('Add user authentication');
    expect(prompt).toContain('Implements JWT-based login');
    expect(prompt).toContain('src/auth.ts');
    expect(prompt).toContain('+ added auth code');
  });

  it('should mark empty title and description in the prompt', async () => {
    (mockAiService.generate as Mock).mockResolvedValue(
      JSON.stringify({ score: 0, summary: 'Empty', issues: [] }),
    );

    const context = mockContext({
      pullRequestTitle: undefined,
      pullRequestDescription: undefined,
    });
    await aspect.run(context);

    const generateCall = (mockAiService.generate as Mock).mock.calls[0];
    if (!generateCall) {
      throw new Error('Expected generate to be called');
    }
    const prompt = generateCall[0] as string;

    expect(prompt).toContain('PR title: (empty)');
    expect(prompt).toContain('PR description: (empty)');
  });

  it('should use default values when optional fields are missing', async () => {
    (mockAiService.generate as Mock).mockResolvedValue(
      JSON.stringify({ score: 70, issues: [{ message: 'Vague description' }] }),
    );

    const context = mockContext();
    const result = await aspect.run(context);

    expect(result.score).toBe(70);
    expect(result.summary).toBe('PR Title & Description Analysis Complete');
    expect(result.issues[0]?.severity).toBe('medium');
    expect(result.issues[0]?.recommendation).toContain('Improve the PR title');
  });

  it('should handle AI service failure gracefully', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    (mockAiService.generate as Mock).mockRejectedValue(new Error('AI Failed'));

    const context = mockContext();
    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.summary).toBe('AI Analysis Failed');
    expect(result.details).toContain('AI Failed');

    consoleSpy.mockRestore();
  });
});
