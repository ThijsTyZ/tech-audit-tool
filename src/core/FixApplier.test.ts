import { describe, expect, it, vi } from 'vitest';

import { applyFixSuggestions, describeSkipReason, fixApplier } from './FixApplier';
import { type FixSuggestion, type FixSuggestionsResult } from '../types';

function createSuggestion(overrides: Partial<FixSuggestion>): FixSuggestion {
  return {
    filePath: 'src/example.ts',
    issue: {
      severity: 'medium',
      message: 'Example issue',
    },
    originalCode: 'const a = 1;',
    suggestedCode: 'const a = 2;',
    explanation: 'Bump the value.',
    ...overrides,
  };
}

function createReader(files: ReadonlyMap<string, string>): (filePath: string) => Promise<string> {
  return async (filePath: string): Promise<string> => {
    const content = files.get(filePath);
    if (content === undefined) {
      throw new Error(`missing ${filePath}`);
    }
    return content;
  };
}

function createResult(suggestions: ReadonlyArray<FixSuggestion>): FixSuggestionsResult {
  return {
    projectName: 'test',
    timestamp: '2026-01-01T00:00:00.000Z',
    suggestions,
    totalIssuesProcessed: suggestions.length,
    totalSuggestionsGenerated: suggestions.length,
  };
}

describe('applyFixSuggestions', () => {
  it('applies a fix whose original snippet matches exactly once', async () => {
    const files = new Map<string, string>([
      ['src/example.ts', 'const header = 0;\nconst a = 1;\nconst footer = 3;\n'],
    ]);
    const writeFile = vi.fn(async (filePath: string, content: string): Promise<void> => {
      files.set(filePath, content);
    });

    const result = await applyFixSuggestions(createResult([createSuggestion({})]), {
      readFile: createReader(files),
      writeFile,
    });

    expect(result.applied).toHaveLength(1);
    expect(result.skipped).toHaveLength(0);
    expect(result.changedFiles).toEqual(['src/example.ts']);
    expect(files.get('src/example.ts')).toBe(
      'const header = 0;\nconst a = 2;\nconst footer = 3;\n',
    );
  });

  it('skips an ambiguous match that appears more than once', async () => {
    const files = new Map<string, string>([['src/example.ts', 'const a = 1;\nconst a = 1;\n']]);
    const writeFile = vi.fn();

    const result = await applyFixSuggestions(createResult([createSuggestion({})]), {
      readFile: createReader(files),
      writeFile,
    });

    expect(result.applied).toHaveLength(0);
    expect(result.skipped[0]?.reason).toBe('ambiguous-match');
    expect(writeFile).not.toHaveBeenCalled();
  });

  it('skips when the original snippet is absent', async () => {
    const files = new Map<string, string>([['src/example.ts', 'const somethingElse = 9;\n']]);

    const result = await applyFixSuggestions(createResult([createSuggestion({})]), {
      readFile: createReader(files),
      writeFile: vi.fn(),
    });

    expect(result.skipped[0]?.reason).toBe('code-not-found');
  });

  it('skips a no-op suggestion', async () => {
    const files = new Map<string, string>([['src/example.ts', 'const a = 1;\n']]);

    const result = await applyFixSuggestions(
      createResult([
        createSuggestion({ originalCode: 'const a = 1;', suggestedCode: 'const a = 1;' }),
      ]),
      {
        readFile: createReader(files),
        writeFile: vi.fn(),
      },
    );

    expect(result.skipped[0]?.reason).toBe('no-op');
  });

  it('skips a whole-file rewrite', async () => {
    const fileContent = 'line one\nline two\nline three\n';
    const files = new Map<string, string>([['src/example.ts', fileContent]]);

    const result = await applyFixSuggestions(
      createResult([
        createSuggestion({ originalCode: fileContent.trim(), suggestedCode: 'totally different' }),
      ]),
      {
        readFile: createReader(files),
        writeFile: vi.fn(),
      },
    );

    expect(result.skipped[0]?.reason).toBe('whole-file-rewrite');
  });

  it('marks every suggestion for an unreadable file as file-not-found', async () => {
    const result = await applyFixSuggestions(
      createResult([createSuggestion({}), createSuggestion({ originalCode: 'const b = 1;' })]),
      {
        readFile: async () => {
          throw new Error('ENOENT');
        },
        writeFile: vi.fn(),
      },
    );

    expect(result.skipped).toHaveLength(2);
    expect(result.skipped.every((entry) => entry.reason === 'file-not-found')).toBe(true);
  });

  it('applies multiple fixes to the same file sequentially', async () => {
    const files = new Map<string, string>([['src/example.ts', 'const a = 1;\nconst b = 2;\n']]);
    const writeFile = vi.fn(async (filePath: string, content: string): Promise<void> => {
      files.set(filePath, content);
    });

    const result = await applyFixSuggestions(
      createResult([
        createSuggestion({ originalCode: 'const a = 1;', suggestedCode: 'const a = 10;' }),
        createSuggestion({ originalCode: 'const b = 2;', suggestedCode: 'const b = 20;' }),
      ]),
      {
        readFile: createReader(files),
        writeFile,
      },
    );

    expect(result.applied).toHaveLength(2);
    expect(writeFile).toHaveBeenCalledTimes(1);
    expect(files.get('src/example.ts')).toBe('const a = 10;\nconst b = 20;\n');
  });
});

describe('describeSkipReason', () => {
  it('returns a human-readable description for each reason', () => {
    expect(describeSkipReason('ambiguous-match')).toMatch(/more than once/);
    expect(describeSkipReason('code-not-found')).toMatch(/not found/);
  });
});

describe('fixApplier.countOccurrences', () => {
  it('counts overlapping occurrences so ambiguous snippets are not treated as unique', () => {
    expect(fixApplier.countOccurrences('aaaa', 'aa')).toBe(3);
    expect(fixApplier.countOccurrences('abcabc', 'bc')).toBe(2);
    expect(fixApplier.countOccurrences('abc', '')).toBe(0);
  });
});
