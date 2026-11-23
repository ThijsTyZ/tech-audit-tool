import { describe, expect, it, vi, type Mock } from 'vitest';
import { z } from 'zod';

import { runChunkedAiAnalysis } from './chunkedAiAnalysis';
import { type AiService } from '../services/AiService';

const schema = z.object({ label: z.string() });

function makeAiService(): AiService {
  return { generate: vi.fn() } as unknown as AiService;
}

function request(prompts: ReadonlyArray<string>): Parameters<typeof runChunkedAiAnalysis>[1] {
  return { systemPrompt: 'system', prompts, schema, schemaName: 'test' };
}

describe('runChunkedAiAnalysis', () => {
  it('calls generate once for a single prompt and propagates a failure directly', async () => {
    const aiService = makeAiService();
    (aiService.generate as Mock).mockRejectedValue(new Error('boom'));

    await expect(runChunkedAiAnalysis(aiService, request(['prompt one']))).rejects.toThrow('boom');
    expect(aiService.generate).toHaveBeenCalledTimes(1);
  });

  it('returns the validated result and full coverage for a single successful prompt', async () => {
    const aiService = makeAiService();
    (aiService.generate as Mock).mockResolvedValue('{"label": "one"}');

    const analysis = await runChunkedAiAnalysis(aiService, request(['prompt one']));

    expect(analysis.results).toEqual([{ label: 'one' }]);
    expect(analysis.coverage).toEqual({
      analysedChunkCount: 1,
      totalChunkCount: 1,
      isTruncated: false,
      invalidItemCount: 0,
    });
    expect(aiService.generate).toHaveBeenCalledWith('prompt one', 'system');
  });

  it('calls generate once per prompt, in order, for multiple chunks', async () => {
    const aiService = makeAiService();
    (aiService.generate as Mock)
      .mockResolvedValueOnce('{"label": "first"}')
      .mockResolvedValueOnce('{"label": "second"}');

    const analysis = await runChunkedAiAnalysis(aiService, request(['prompt one', 'prompt two']));

    expect(analysis.results).toEqual([{ label: 'first' }, { label: 'second' }]);
    expect(aiService.generate).toHaveBeenNthCalledWith(1, 'prompt one', 'system');
    expect(aiService.generate).toHaveBeenNthCalledWith(2, 'prompt two', 'system');
  });

  it('skips a failing chunk and records it as partial coverage', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const aiService = makeAiService();
    (aiService.generate as Mock)
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockResolvedValueOnce('{"label": "ok"}');

    const analysis = await runChunkedAiAnalysis(aiService, request(['prompt one', 'prompt two']));

    expect(analysis.results).toEqual([{ label: 'ok' }]);
    expect(analysis.coverage).toMatchObject({ analysedChunkCount: 1, totalChunkCount: 2 });
    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it('skips a chunk whose response does not match the schema', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const aiService = makeAiService();
    (aiService.generate as Mock)
      .mockResolvedValueOnce('{"label": 42}')
      .mockResolvedValueOnce('{"label": "ok"}');

    const analysis = await runChunkedAiAnalysis(aiService, request(['prompt one', 'prompt two']));

    expect(analysis.results).toEqual([{ label: 'ok' }]);
    expect(analysis.coverage).toMatchObject({ analysedChunkCount: 1, totalChunkCount: 2 });
    consoleSpy.mockRestore();
  });

  it('throws the last error when every chunk fails', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const aiService = makeAiService();
    (aiService.generate as Mock)
      .mockRejectedValueOnce(new Error('first failed'))
      .mockRejectedValueOnce(new Error('second failed'));

    await expect(
      runChunkedAiAnalysis(aiService, request(['prompt one', 'prompt two'])),
    ).rejects.toThrow('second failed');
    consoleSpy.mockRestore();
  });
});
