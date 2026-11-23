import { type z } from 'zod';

import { combineCoverage, coverageOf, requestAiJson } from './aiStructuredResponse';
import { type AiService } from '../services/AiService';
import { type AiAnalysisCoverage } from '../types';

/** One AI analysis split over several prompts (diff chunks) that share a schema. */
export interface ChunkedAiRequest<T> {
  readonly systemPrompt: string;
  readonly prompts: ReadonlyArray<string>;
  readonly schema: z.ZodType<T>;
  readonly schemaName: string;
}

/** The validated responses of the chunks that succeeded, and how complete the analysis is. */
export interface ChunkedAiAnalysis<T> {
  readonly results: ReadonlyArray<T>;
  readonly coverage: AiAnalysisCoverage;
}

/**
 * Calls the AI service once per prompt chunk (see `chunkDiffText`) and validates each
 * response against the schema (see `requestAiJson`), so a large PR's diff can be analyzed
 * across multiple requests instead of a single one failing or truncating. Chunks are
 * processed sequentially (not in parallel) to keep behavior predictable and avoid bursting
 * provider rate limits on large PRs.
 *
 * With a single chunk (the common case), a failure propagates directly, same as a plain
 * non-chunked call would. With multiple chunks, a chunk whose call or response fails is
 * skipped rather than failing the whole aspect, and `coverage` records it, so the report shows
 * the analysis as partial instead of looking complete. Throws only if every chunk failed.
 */
export async function runChunkedAiAnalysis<T>(
  aiService: AiService,
  request: ChunkedAiRequest<T>,
): Promise<ChunkedAiAnalysis<T>> {
  const { prompts, systemPrompt, schema, schemaName } = request;
  const singlePrompt = prompts.length === 1 ? prompts[0] : undefined;
  if (singlePrompt !== undefined) {
    const response = await requestAiJson(aiService, {
      prompt: singlePrompt,
      systemPrompt,
      schema,
      schemaName,
    });
    return { results: [response.value], coverage: coverageOf(response) };
  }

  const results: Array<T> = [];
  const coverages: Array<AiAnalysisCoverage> = [];
  let lastError: Error | undefined;

  for (const prompt of prompts) {
    try {
      const response = await requestAiJson(aiService, { prompt, systemPrompt, schema, schemaName });
      results.push(response.value);
      coverages.push(coverageOf(response));
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      coverages.push({
        analysedChunkCount: 0,
        totalChunkCount: 1,
        isTruncated: false,
        invalidItemCount: 0,
      });
      console.error('AI analysis failed for one diff chunk, skipping it:', error);
    }
  }

  if (results.length === 0 && lastError !== undefined) {
    throw lastError;
  }

  return { results, coverage: combineCoverage(coverages) };
}
