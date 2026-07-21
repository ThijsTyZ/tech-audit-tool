import { describe, expect, it, vi, type Mock } from 'vitest';

import { runChunkedAiAnalysis } from './chunkedAiAnalysis';
import { type AiService } from '../services/AiService';

function makeAiService(): AiService {
  return { generate: vi.fn() } as unknown as AiService;
}

describe('runChunkedAiAnalysis', () => {
  it('calls generate once for a single prompt and propagates a failure directly', async () => {
    const aiService = makeAiService();
    (aiService.generate as Mock).mockRejectedValue(new Error('boom'));

    await expect(
      runChunkedAiAnalysis(aiService, 'system', ['prompt one'], (response) => response),
    ).rejects.toThrow('boom');
    expect(aiService.generate).toHaveBeenCalledTimes(1);
  });

  it('returns the parsed result for a single successful prompt', async () => {
    const aiService = makeAiService();
    (aiService.generate as Mock).mockResolvedValue('raw response');

    const results = await runChunkedAiAnalysis(aiService, 'system', ['prompt one'], (response) =>
      response.toUpperCase(),
    );

    expect(results).toEqual(['RAW RESPONSE']);
    expect(aiService.generate).toHaveBeenCalledWith('prompt one', 'system');
  });

  it('calls generate once per prompt, in order, for multiple chunks', async () => {
    const aiService = makeAiService();
    (aiService.generate as Mock).mockResolvedValueOnce('first').mockResolvedValueOnce('second');

    const results = await runChunkedAiAnalysis(
      aiService,
      'system',
      ['prompt one', 'prompt two'],
      (response) => response,
    );

    expect(results).toEqual(['first', 'second']);
    expect(aiService.generate).toHaveBeenNthCalledWith(1, 'prompt one', 'system');
    expect(aiService.generate).toHaveBeenNthCalledWith(2, 'prompt two', 'system');
  });

  it('skips a chunk whose call fails and returns results from the others', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const aiService = makeAiService();
    (aiService.generate as Mock)
      .mockRejectedValueOnce(new Error('chunk failed'))
      .mockResolvedValueOnce('ok');

    const results = await runChunkedAiAnalysis(
      aiService,
      'system',
      ['prompt one', 'prompt two'],
      (response) => response,
    );

    expect(results).toEqual(['ok']);
    consoleSpy.mockRestore();
  });

  it('skips a chunk whose parser throws and returns results from the others', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const aiService = makeAiService();
    (aiService.generate as Mock).mockResolvedValueOnce('bad').mockResolvedValueOnce('good');

    const results = await runChunkedAiAnalysis(
      aiService,
      'system',
      ['prompt one', 'prompt two'],
      (response) => {
        if (response === 'bad') throw new Error('parse failed');
        return response;
      },
    );

    expect(results).toEqual(['good']);
    consoleSpy.mockRestore();
  });

  it('throws when every chunk fails', async () => {
    const consoleSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const aiService = makeAiService();
    (aiService.generate as Mock).mockRejectedValue(new Error('all failed'));

    await expect(
      runChunkedAiAnalysis(
        aiService,
        'system',
        ['prompt one', 'prompt two'],
        (response) => response,
      ),
    ).rejects.toThrow('all failed');
    consoleSpy.mockRestore();
  });

  it('returns an empty array for an empty prompt list', async () => {
    const aiService = makeAiService();

    const results = await runChunkedAiAnalysis(aiService, 'system', [], (response) => response);

    expect(results).toEqual([]);
    expect(aiService.generate).not.toHaveBeenCalled();
  });
});
