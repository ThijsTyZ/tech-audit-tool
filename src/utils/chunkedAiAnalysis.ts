import { type AiService } from '../services/AiService';

/**
 * Calls the AI service once per prompt chunk (see `chunkDiffText`) and parses
 * each response, so a large PR's diff can be analyzed across multiple
 * requests instead of a single one failing or truncating. Chunks are
 * processed sequentially (not in parallel) to keep behavior predictable and
 * avoid bursting provider rate limits on large PRs.
 *
 * With a single chunk (the common case), a failure propagates directly, same
 * as a plain non-chunked call would. With multiple chunks, a chunk whose call
 * or parse fails is skipped rather than failing the whole aspect — partial
 * results from the chunks that did succeed are still useful. Throws only if
 * every chunk failed.
 */
export async function runChunkedAiAnalysis<T>(
  aiService: AiService,
  systemPrompt: string,
  prompts: ReadonlyArray<string>,
  parseResponse: (response: string) => T,
): Promise<ReadonlyArray<T>> {
  const singlePrompt = prompts.length === 1 ? prompts[0] : undefined;
  if (singlePrompt !== undefined) {
    const response = await aiService.generate(singlePrompt, systemPrompt);
    return [parseResponse(response)];
  }

  const results: Array<T> = [];
  let lastError: Error | undefined;

  for (const prompt of prompts) {
    try {
      const response = await aiService.generate(prompt, systemPrompt);
      results.push(parseResponse(response));
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      console.error('AI analysis failed for one diff chunk, skipping it:', error);
    }
  }

  if (results.length === 0 && lastError !== undefined) {
    throw lastError;
  }

  return results;
}
