import { z } from 'zod';

import { parseAiResponseWithRepairInfo } from './aiResponseParser';
import {
  type AiGeneration,
  type AiGenerationOptions,
  type AiResponseFormat,
  type AiService,
} from '../services/AiService';
import { type AiAnalysisCoverage, type Severity } from '../types';

/** One AI call whose JSON response must match `schema`. */
export interface AiJsonRequest<T> {
  readonly prompt: string;
  readonly systemPrompt: string;
  readonly schema: z.ZodType<T>;
  /** A short identifier for the schema, sent to providers with native structured output. */
  readonly schemaName: string;
}

/** A validated AI response. */
export interface AiJsonResponse<T> {
  readonly value: T;
  /** The response was cut off at the output-token limit even after a retry with more room. */
  readonly isTruncated: boolean;
  /** Items (array elements) that did not match the schema and were dropped. */
  readonly invalidItemCount: number;
}

/** The validated value and how many invalid items were dropped to get it. */
export interface AiValidationResult<T> {
  readonly value: T;
  readonly invalidItemCount: number;
}

/** A finding's severity; responses are lower-cased before validation, so `High` is accepted. */
export const severitySchema = z.enum([
  'critical',
  'high',
  'medium',
  'low',
  'info',
] as const satisfies ReadonlyArray<Severity>);

/** A 1-based line number; a model that is unsure must omit it rather than guess `0`. */
export const lineNumberSchema = z.number().int().positive();

/** A 0–100 score. */
export const scoreSchema = z.number().min(0).max(100);

const truncationRetryFactor = 2;
/** Passes of drop-the-invalid-items-and-revalidate; nested arrays can need more than one. */
const maxValidationPasses = 10;
/** JSON-schema keywords outside the subset that strict structured output accepts. */
const unsupportedSchemaKeywords = new Set([
  '$schema',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
  'multipleOf',
  'minLength',
  'maxLength',
  'pattern',
  'format',
  'minItems',
  'maxItems',
  'default',
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Rewrites a JSON schema into the strict subset providers accept: every object lists all its
 * properties as required, optional ones become nullable, extra properties are refused, and
 * keywords such as `minimum` are dropped (the zod schema still checks them).
 */
export function toStrictJsonSchema(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map((entry) => toStrictJsonSchema(entry));
  if (!isRecord(schema)) return schema;

  const strict: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(schema)) {
    if (unsupportedSchemaKeywords.has(key)) continue;
    strict[key] = key === 'properties' || key === 'required' ? value : toStrictJsonSchema(value);
  }

  const properties = schema['properties'];
  if (schema['type'] === 'object' && isRecord(properties)) {
    const required = new Set(
      Array.isArray(schema['required']) ? schema['required'].map(String) : [],
    );
    strict['properties'] = Object.fromEntries(
      Object.entries(properties).map(([name, property]) => {
        const strictProperty = toStrictJsonSchema(property);
        return [
          name,
          required.has(name) ? strictProperty : { anyOf: [strictProperty, { type: 'null' }] },
        ];
      }),
    );
    strict['required'] = Object.keys(properties);
    strict['additionalProperties'] = false;
  }
  return strict;
}

/** The provider-facing form of a zod schema. */
export function toResponseFormat(name: string, schema: z.ZodType): AiResponseFormat {
  const jsonSchema = toStrictJsonSchema(
    z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }),
  );
  return { name, jsonSchema: isRecord(jsonSchema) ? jsonSchema : {} };
}

/**
 * Prepares a parsed response for validation: drops `null` properties (strict structured output
 * sends `null` for an omitted optional field) and lower-cases `severity` values.
 */
function normalizeResponse(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((entry) => normalizeResponse(entry));
  if (!isRecord(value)) return value;
  const normalized: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) {
    if (entry === null) continue;
    normalized[key] =
      key === 'severity' && typeof entry === 'string'
        ? entry.trim().toLowerCase()
        : normalizeResponse(entry);
  }
  return normalized;
}

/** The path of the array element an issue lies in (up to its innermost index), if any. */
function toItemPath(path: ReadonlyArray<PropertyKey>): ReadonlyArray<PropertyKey> | undefined {
  const lastIndex = path.findLastIndex((segment) => typeof segment === 'number');
  return lastIndex === -1 ? undefined : path.slice(0, lastIndex + 1);
}

function resolvePath(root: unknown, path: ReadonlyArray<PropertyKey>): unknown {
  let current: unknown = root;
  for (const segment of path) {
    if (Array.isArray(current) && typeof segment === 'number') {
      current = current[segment];
    } else if (isRecord(current) && typeof segment === 'string') {
      current = current[segment];
    } else {
      return undefined;
    }
  }
  return current;
}

function isPathPrefix(
  prefix: ReadonlyArray<PropertyKey>,
  path: ReadonlyArray<PropertyKey>,
): boolean {
  return prefix.length < path.length && prefix.every((segment, index) => segment === path[index]);
}

/**
 * Removes the array elements at `itemPaths` from `root`; returns how many were removed. An
 * element inside another removed element goes with it, and deeper arrays are handled first,
 * so removing an ancestor never shifts the indices of a path that is still to be resolved.
 */
function removeItems(
  root: unknown,
  allItemPaths: ReadonlyArray<ReadonlyArray<PropertyKey>>,
): number {
  const itemPaths = allItemPaths.filter(
    (itemPath) => !allItemPaths.some((other) => isPathPrefix(other, itemPath)),
  );
  const indicesByParent = new Map<
    string,
    { path: ReadonlyArray<PropertyKey>; indices: Set<number> }
  >();
  for (const itemPath of itemPaths) {
    const parentPath = itemPath.slice(0, -1);
    const index = itemPath.at(-1);
    if (typeof index !== 'number') continue;
    const key = JSON.stringify(parentPath.map(String));
    const entry = indicesByParent.get(key) ?? { path: parentPath, indices: new Set<number>() };
    entry.indices.add(index);
    indicesByParent.set(key, entry);
  }

  let removedCount = 0;
  const parents = [...indicesByParent.values()].toSorted(
    (first, second) => second.path.length - first.path.length,
  );
  for (const { path, indices } of parents) {
    const parent = resolvePath(root, path);
    if (!Array.isArray(parent)) continue;
    for (const index of [...indices].toSorted((a, b) => b - a)) {
      if (index < parent.length) {
        parent.splice(index, 1);
        removedCount += 1;
      }
    }
  }
  return removedCount;
}

/**
 * Validates a parsed AI response. An array element that does not match its schema (a finding
 * with an unknown severity, a non-numeric line) is dropped and counted rather than used; a
 * response whose own shape is wrong throws, so the aspect fails visibly instead of scoring
 * on bad data.
 */
export function validateAiValue<T>(schema: z.ZodType<T>, raw: unknown): AiValidationResult<T> {
  const candidate = normalizeResponse(raw);
  let invalidItemCount = 0;
  for (let pass = 0; pass < maxValidationPasses; pass++) {
    const result = schema.safeParse(candidate);
    if (result.success) {
      // Every root field of most schemas is optional, so an unrelated object (an error
      // message, say) would be stripped to an empty object and pass as a complete analysis.
      if (isRecord(result.data) && Object.keys(result.data).length === 0) {
        throw new Error('AI response does not match the expected schema: no expected field');
      }
      return { value: result.data, invalidItemCount };
    }

    const itemPaths = result.error.issues.map((issue) => toItemPath(issue.path));
    const removableItemPaths = itemPaths.filter((itemPath) => itemPath !== undefined);
    if (removableItemPaths.length < itemPaths.length) {
      throw new Error(
        `AI response does not match the expected schema: ${z.prettifyError(result.error)}`,
      );
    }
    const removedCount = removeItems(candidate, removableItemPaths);
    if (removedCount === 0) break;
    invalidItemCount += removedCount;
  }
  throw new Error('AI response does not match the expected schema');
}

async function generate(
  aiService: AiService,
  request: AiJsonRequest<unknown>,
  options: AiGenerationOptions,
): Promise<AiGeneration> {
  if (aiService.generateWithUsage !== undefined) {
    return aiService.generateWithUsage(request.prompt, request.systemPrompt, options);
  }
  return { text: await aiService.generate(request.prompt, request.systemPrompt) };
}

/**
 * Makes one AI call whose response must be JSON matching `request.schema`. Providers with
 * native structured output (Anthropic, OpenAI) are constrained to the schema; every response
 * is validated. A response cut off at the output-token limit is retried once with twice the
 * room; if it is still cut off (or a provider that does not report its stop reason returned
 * truncated JSON) the repaired remainder is used and `isTruncated` says so.
 */
export async function requestAiJson<T>(
  aiService: AiService,
  request: AiJsonRequest<T>,
): Promise<AiJsonResponse<T>> {
  const responseFormat = toResponseFormat(request.schemaName, request.schema);
  let generation = await generate(aiService, request, { responseFormat });
  if (generation.isTruncated === true) {
    console.warn(
      `AI response (${request.schemaName}) hit the output-token limit; retrying with a higher limit.`,
    );
    generation = await generate(aiService, request, {
      responseFormat,
      outputTokenFactor: truncationRetryFactor,
    });
  }

  const parsed = parseAiResponseWithRepairInfo(generation.text);
  const { value, invalidItemCount } = validateAiValue(request.schema, parsed.value);
  return {
    value,
    isTruncated: generation.isTruncated === true || parsed.isRepaired,
    invalidItemCount,
  };
}

/** Coverage of an aspect that made one AI call and got `response`. */
export function coverageOf(response: AiJsonResponse<unknown>): AiAnalysisCoverage {
  return {
    analysedChunkCount: 1,
    totalChunkCount: 1,
    isTruncated: response.isTruncated,
    invalidItemCount: response.invalidItemCount,
  };
}

/** Adds up the coverage of several AI calls (or groups of calls) of one aspect. */
export function combineCoverage(coverages: ReadonlyArray<AiAnalysisCoverage>): AiAnalysisCoverage {
  return {
    analysedChunkCount: coverages.reduce((sum, coverage) => sum + coverage.analysedChunkCount, 0),
    totalChunkCount: coverages.reduce((sum, coverage) => sum + coverage.totalChunkCount, 0),
    isTruncated: coverages.some((coverage) => coverage.isTruncated),
    invalidItemCount: coverages.reduce((sum, coverage) => sum + coverage.invalidItemCount, 0),
  };
}

/**
 * Whether part of the analysis is missing: a chunk was skipped or a response was cut off.
 * Dropped invalid items alone do not count; they are reported, but the rest was analysed.
 */
export function isCoverageIncomplete(coverage: AiAnalysisCoverage | undefined): boolean {
  return (
    coverage !== undefined &&
    (coverage.analysedChunkCount < coverage.totalChunkCount || coverage.isTruncated)
  );
}

/**
 * A one-line description of what is missing from an aspect's AI analysis, for the reports;
 * undefined when the analysis is complete and no item was dropped.
 */
export function describeCoverageGaps(coverage: AiAnalysisCoverage | undefined): string | undefined {
  if (coverage === undefined) return undefined;
  const gaps: Array<string> = [];
  if (coverage.analysedChunkCount < coverage.totalChunkCount) {
    gaps.push(
      `only ${coverage.analysedChunkCount.toString()} of ${coverage.totalChunkCount.toString()} AI calls succeeded, so part of the change was not analysed`,
    );
  }
  if (coverage.isTruncated) {
    gaps.push('an AI response was cut off at the output-token limit, so findings may be missing');
  }
  if (coverage.invalidItemCount > 0) {
    gaps.push(
      `${coverage.invalidItemCount.toString()} AI finding(s) did not match the expected format and were dropped`,
    );
  }
  return gaps.length === 0 ? undefined : gaps.join('; ');
}
