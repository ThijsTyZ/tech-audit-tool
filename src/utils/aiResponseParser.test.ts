import { describe, it, expect } from 'vitest';

import { parseAiResponse } from './aiResponseParser';

describe('parseAiResponse', () => {
  it('should parse valid JSON', () => {
    const json = '{"key": "value"}';
    const result = parseAiResponse<{ key: string }>(json);
    expect(result).toEqual({ key: 'value' });
  });

  it('should strip markdown code fences with json language tag', () => {
    const json = '```json\n{"key": "value"}\n```';
    const result = parseAiResponse<{ key: string }>(json);
    expect(result).toEqual({ key: 'value' });
  });

  it('should strip markdown code fences without language tag', () => {
    const json = '```\n{"key": "value"}\n```';
    const result = parseAiResponse<{ key: string }>(json);
    expect(result).toEqual({ key: 'value' });
  });

  it('should extract JSON from surrounding text', () => {
    const json = 'Here is the JSON:\n{"key": "value"}\nHope it helps!';
    const result = parseAiResponse<{ key: string }>(json);
    expect(result).toEqual({ key: 'value' });
  });

  it('should handle trailing commas', () => {
    const json = '{"key": "value",}';
    const result = parseAiResponse<{ key: string }>(json);
    expect(result).toEqual({ key: 'value' });
  });

  it('should handle nested structures with trailing commas', () => {
    const json = '{"key": ["value",], "obj": {"nested": "value",}}';
    const result = parseAiResponse<{ key: Array<string>; obj: { nested: string } }>(json);
    expect(result).toEqual({ key: ['value'], obj: { nested: 'value' } });
  });

  // Unclosed strings are not reliably supported by the current repair logic and may only be
  // repaired incidentally in some truncated cases. The parser focuses on closing structural
  // elements (braces/brackets).
  it('should repair truncated JSON structure (missing closing brace)', () => {
    const json = '{"key": "value"';
    const result = parseAiResponse<{ key: string }>(json);
    expect(result).toEqual({ key: 'value' });
  });

  it('should repair truncated JSON structure (missing closing bracket)', () => {
    const json2 = '{"list": ["item"]'; // This is valid but missing }
    const result = parseAiResponse<{ list: Array<string> }>(json2);
    expect(result).toEqual({ list: ['item'] });
  });

  it('should repair truncated JSON with nested array of objects (LIFO order)', () => {
    // Truncated mid-array: {"score": 80, "summary": "Good", "issues": [{"name": "x"}
    // The inner object is complete but array and outer object are not closed
    // Should append: ]} (LIFO: close array, then outer object)
    const truncatedJson = `{
   "score": 80,
   "summary": "Good",
   "issues": [
     {
       "name": "badVar",
       "reason": "unclear",
       "location": "test.ts:1",
       "improvement": "betterVarName",
       "severity": "low"
     }`;

    interface TruncatedResult {
      score: number;
      summary: string;
      issues: Array<{
        name: string;
        reason: string;
        location: string;
        improvement: string;
        severity: string;
      }>;
    }

    const result = parseAiResponse<TruncatedResult>(truncatedJson);
    expect(result.score).toBe(80);
    expect(result.summary).toBe('Good');
    expect(result.issues).toHaveLength(1);
  });

  it('should repair deeply nested structures in correct LIFO order', () => {
    // Complex nesting: {"metadata": {"items": [{"nested": {...}}
    // Multiple levels deep - should close in LIFO: }]}} (object, array, object, object)
    const truncatedJson = `{
   "score": 90,
   "summary": "Excellent",
   "issues": [],
   "metadata": {
     "items": [
       {
         "id": 1,
         "nested": {
           "value": "test"
         }
       }`;

    interface DeepResult {
      score: number;
      summary: string;
      issues: Array<unknown>;
      metadata: {
        items: Array<{
          id: number;
          nested: {
            value: string;
          };
        }>;
      };
    }

    const result = parseAiResponse<DeepResult>(truncatedJson);
    expect(result.score).toBe(90);
    expect(result.summary).toBe('Excellent');
    expect(result.issues).toHaveLength(0);
    expect(result.metadata.items[0]?.nested.value).toBe('test');
  });

  it('should handle truncation with trailing comma correctly', () => {
    // Truncated after a complete item with comma - should truncate at comma then close structures
    const truncatedJson = `{
   "score": 85,
   "summary": "Good",
   "issues": [
     {"name": "x", "reason": "bad", "location": "file.ts:1", "improvement": "better", "severity": "low"},`;

    interface IssuesResult {
      score: number;
      issues: Array<{ name: string }>;
    }

    const result = parseAiResponse<IssuesResult>(truncatedJson);
    expect(result.score).toBe(85);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.name).toBe('x');
  });

  it('should repair nested architecture JSON response missing outer root brace', () => {
    const rawOutput = `{"score":68,"summary":"This diff primarily shows refactoring.","architecturalStyle":"Angular modular monolith",
"detailedAnalysis":{
"techStack":{"frontend":["Angular","PrimeNG"],"backend":[]},
"designPatterns":[{"pattern":"Reactive Forms","assessment":"Used consistently"}],
"keyObservations":["Observation 1"],
"recommendations": [
{"severity":"medium","message":"Diff content mismatch","details":"Details","filePath":"src/app/form.html","recommendation":"Split PR"}
]}`;

    interface ArchResult {
      score: number;
      summary: string;
      architecturalStyle: string;
      detailedAnalysis: {
        techStack: { frontend: Array<string> };
        recommendations: Array<{ message: string }>;
      };
    }

    const result = parseAiResponse<ArchResult>(rawOutput);
    expect(result.score).toBe(68);
    expect(result.summary).toBe('This diff primarily shows refactoring.');
    expect(result.architecturalStyle).toBe('Angular modular monolith');
    expect(result.detailedAnalysis.techStack.frontend).toContain('Angular');
    expect(result.detailedAnalysis.recommendations[0]?.message).toBe('Diff content mismatch');
  });

  it('should throw error if no JSON found', () => {
    const json = 'Just text';
    expect(() => parseAiResponse(json)).toThrow('No JSON found');
  });

  it('should throw error if JSON is invalid and cannot be repaired', () => {
    const json = '{"key": "value" broken';
    expect(() => parseAiResponse(json)).toThrow();
  });
});
