import { describe, expect, it, vi, type Mock } from 'vitest';
import { z } from 'zod';

import {
  combineCoverage,
  describeCoverageGaps,
  isCoverageIncomplete,
  lineNumberSchema,
  requestAiJson,
  severitySchema,
  toResponseFormat,
  validateAiValue,
} from './aiStructuredResponse';
import { type AiGeneration, type AiService } from '../services/AiService';

const findingsSchema = z.object({
  score: z.number().optional(),
  issues: z
    .array(
      z.object({
        severity: severitySchema,
        message: z.string(),
        line: lineNumberSchema.optional(),
      }),
    )
    .optional(),
});

function serviceWithGenerations(...generations: ReadonlyArray<AiGeneration>): AiService {
  const generateWithUsage = vi.fn();
  for (const generation of generations) generateWithUsage.mockResolvedValueOnce(generation);
  return {
    generate: vi.fn(),
    generateWithUsage,
    setModel: vi.fn(),
    setEffort: vi.fn(),
    getAvailableModels: vi.fn(),
  };
}

describe('validateAiValue', () => {
  it('drops and counts findings with an unknown severity or a non-numeric line', () => {
    const result = validateAiValue(findingsSchema, {
      score: 70,
      issues: [
        { severity: 'High', message: 'kept, severity normalised' },
        { severity: 'catastrophic', message: 'unknown severity' },
        { severity: 'low', message: 'bad line', line: 'twelve' },
        { severity: 'medium', message: 'kept', line: null },
      ],
    });

    expect(result.invalidItemCount).toBe(2);
    expect(result.value.issues).toEqual([
      { severity: 'high', message: 'kept, severity normalised' },
      { severity: 'medium', message: 'kept' },
    ]);
  });

  it('removes nested items before their ancestors so sibling indices stay valid', () => {
    const layersSchema = z.object({
      layers: z.array(z.object({ quality: z.string(), technologies: z.array(z.string()) })),
    });

    const result = validateAiValue(layersSchema, {
      layers: [
        { quality: 1, technologies: ['a'] },
        { quality: 'good', technologies: [2, 'b'] },
        { quality: 'fine', technologies: ['c', 'd'] },
      ],
    });

    expect(result.invalidItemCount).toBe(2);
    expect(result.value.layers).toEqual([
      { quality: 'good', technologies: ['b'] },
      { quality: 'fine', technologies: ['c', 'd'] },
    ]);
  });

  it('rejects a response that contains none of the expected fields', () => {
    expect(() => validateAiValue(findingsSchema, { error: 'analysis unavailable' })).toThrow(
      'AI response does not match the expected schema',
    );
  });

  it('throws when the response itself has the wrong shape', () => {
    expect(() => validateAiValue(findingsSchema, { score: 'high', issues: [] })).toThrow(
      'AI response does not match the expected schema',
    );
  });
});

describe('toResponseFormat', () => {
  it('produces a strict schema: all properties required, optional ones nullable', () => {
    const format = toResponseFormat('findings', findingsSchema);
    const schema = format.jsonSchema as Readonly<Record<string, unknown>> & {
      readonly properties: Readonly<Record<string, unknown>>;
    };

    expect(format.name).toBe('findings');
    expect(schema['required']).toEqual(['score', 'issues']);
    expect(schema['additionalProperties']).toBe(false);
    expect(schema.properties['score']).toEqual({ anyOf: [{ type: 'number' }, { type: 'null' }] });
    expect(JSON.stringify(schema)).not.toContain('exclusiveMinimum');
    expect(JSON.stringify(schema)).toContain('"enum":["critical","high","medium","low","info"]');
  });
});

describe('requestAiJson', () => {
  it('passes the response format to the provider and validates the response', async () => {
    const aiService = serviceWithGenerations({
      text: '{"score": 80, "issues": [{"severity": "low", "message": "m", "line": null}]}',
      isTruncated: false,
    });

    const response = await requestAiJson(aiService, {
      prompt: 'p',
      systemPrompt: 's',
      schema: findingsSchema,
      schemaName: 'findings',
    });

    expect(response).toEqual({
      value: { score: 80, issues: [{ severity: 'low', message: 'm' }] },
      isTruncated: false,
      invalidItemCount: 0,
    });
    const options = (aiService.generateWithUsage as Mock).mock.calls[0]?.[2] as {
      responseFormat: { name: string };
    };
    expect(options.responseFormat.name).toBe('findings');
  });

  it('retries a truncated response with a higher output-token limit', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const aiService = serviceWithGenerations(
      { text: '{"score": 80, "issues": [{"severity": "lo', isTruncated: true },
      { text: '{"score": 80, "issues": []}', isTruncated: false },
    );

    const response = await requestAiJson(aiService, {
      prompt: 'p',
      systemPrompt: 's',
      schema: findingsSchema,
      schemaName: 'findings',
    });

    expect(response.isTruncated).toBe(false);
    expect(response.value).toEqual({ score: 80, issues: [] });
    expect(aiService.generateWithUsage).toHaveBeenCalledTimes(2);
    expect((aiService.generateWithUsage as Mock).mock.calls[1]?.[2]).toMatchObject({
      outputTokenFactor: 2,
    });
    warnSpy.mockRestore();
  });

  it('reports truncation when the retry is cut off too', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const truncated = {
      text: '{"score": 80, "issues": [{"severity": "low", "message": "m"}, {"sev',
      isTruncated: true,
    };
    const aiService = serviceWithGenerations(truncated, truncated);

    const response = await requestAiJson(aiService, {
      prompt: 'p',
      systemPrompt: 's',
      schema: findingsSchema,
      schemaName: 'findings',
    });

    expect(response.isTruncated).toBe(true);
    expect(response.value.issues).toEqual([{ severity: 'low', message: 'm' }]);
    warnSpy.mockRestore();
  });

  it('detects truncated JSON from a service that does not report its stop reason', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const aiService = {
      generate: vi
        .fn()
        .mockResolvedValue('{"score": 80, "issues": [{"severity": "low", "message": "m"}, {"sev'),
    } as unknown as AiService;

    const response = await requestAiJson(aiService, {
      prompt: 'p',
      systemPrompt: 's',
      schema: findingsSchema,
      schemaName: 'findings',
    });

    expect(response.isTruncated).toBe(true);
    warnSpy.mockRestore();
  });
});

describe('coverage helpers', () => {
  it('combines coverage and describes what is missing', () => {
    const coverage = combineCoverage([
      { analysedChunkCount: 1, totalChunkCount: 1, isTruncated: false, invalidItemCount: 1 },
      { analysedChunkCount: 0, totalChunkCount: 1, isTruncated: false, invalidItemCount: 0 },
    ]);

    expect(coverage).toEqual({
      analysedChunkCount: 1,
      totalChunkCount: 2,
      isTruncated: false,
      invalidItemCount: 1,
    });
    expect(isCoverageIncomplete(coverage)).toBe(true);
    expect(describeCoverageGaps(coverage)).toBe(
      'only 1 of 2 AI calls succeeded, so part of the change was not analysed; 1 AI finding(s) did not match the expected format and were dropped',
    );
  });

  it('treats complete coverage as complete, with or without dropped items', () => {
    const complete = {
      analysedChunkCount: 1,
      totalChunkCount: 1,
      isTruncated: false,
      invalidItemCount: 0,
    };
    expect(isCoverageIncomplete(complete)).toBe(false);
    expect(isCoverageIncomplete({ ...complete, invalidItemCount: 3 })).toBe(false);
    expect(isCoverageIncomplete({ ...complete, isTruncated: true })).toBe(true);
    expect(describeCoverageGaps(complete)).toBeUndefined();
    expect(isCoverageIncomplete(undefined)).toBe(false);
  });
});
