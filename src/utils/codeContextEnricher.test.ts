import { describe, expect, it, vi } from 'vitest';

import { type AspectId, type AuditResult } from '../types';
import { enrichResultWithCodeContext } from './codeContextEnricher';

const fileContent = [
  'import React from "react";',
  '',
  'function App() {',
  '  const x = 1;',
  '  const y = 2;',
  '  console.log(x + y);',
  '  return <div />;',
  '}',
  '',
  'export default App;',
].join('\n');

function makeResult(
  issues: ReadonlyArray<{
    readonly filePath?: string;
    readonly line?: number;
    readonly snippet?: string;
  }>,
): AuditResult {
  return {
    projectName: 'test',
    timestamp: '2024-01-01T00:00:00.000Z',
    overallScore: 80,
    aspects: [
      {
        aspectId: 'test-aspect' as AspectId,
        aspectName: 'Test Aspect',
        score: 80,
        summary: 'Test',
        details: '',
        issues: issues.map((issue) => ({
          severity: 'medium' as const,
          message: 'test issue',
          ...issue,
        })),
      },
    ],
  };
}

describe('enrichResultWithCodeContext', () => {
  it('should add codeContext for issue with filePath and line', async () => {
    const result = makeResult([{ filePath: 'src/app.ts', line: 4 }]);
    const readFile = vi.fn().mockResolvedValue(fileContent);

    const enriched = await enrichResultWithCodeContext(result, readFile);

    const issue = enriched.aspects[0]?.issues[0];
    expect(issue?.codeContext).toBeDefined();
    expect(issue?.codeContext?.lines).toHaveLength(7); // lines 1-7
    expect(issue?.codeContext?.lines[3]?.isIssueLine).toBe(true);
    expect(issue?.codeContext?.lines[3]?.lineNumber).toBe(4);
    expect(issue?.codeContext?.lines[3]?.content).toBe('  const x = 1;');
  });

  it('should not modify issue without filePath', async () => {
    const result = makeResult([{ line: 4 }]);
    const readFile = vi.fn();

    const enriched = await enrichResultWithCodeContext(result, readFile);

    expect(enriched.aspects[0]?.issues[0]?.codeContext).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
  });

  it('should not modify issue without line', async () => {
    const result = makeResult([{ filePath: 'src/app.ts' }]);
    const readFile = vi.fn();

    const enriched = await enrichResultWithCodeContext(result, readFile);

    expect(enriched.aspects[0]?.issues[0]?.codeContext).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
  });

  it('should not modify issue with line <= 0', async () => {
    const result = makeResult([{ filePath: 'src/app.ts', line: 0 }]);
    const readFile = vi.fn();

    const enriched = await enrichResultWithCodeContext(result, readFile);

    expect(enriched.aspects[0]?.issues[0]?.codeContext).toBeUndefined();
    expect(readFile).not.toHaveBeenCalled();
  });

  it('should read each file only once for multiple issues in the same file', async () => {
    const result = makeResult([
      { filePath: 'src/app.ts', line: 4 },
      { filePath: 'src/app.ts', line: 6 },
    ]);
    const readFile = vi.fn().mockResolvedValue(fileContent);

    await enrichResultWithCodeContext(result, readFile);

    expect(readFile).toHaveBeenCalledTimes(1);
    expect(readFile).toHaveBeenCalledWith('src/app.ts');
  });

  it('should handle file read failure gracefully', async () => {
    const result = makeResult([{ filePath: 'nonexistent.ts', line: 1 }]);
    const readFile = vi.fn().mockRejectedValue(new Error('ENOENT'));

    const enriched = await enrichResultWithCodeContext(result, readFile);

    expect(enriched.aspects[0]?.issues[0]?.codeContext).toBeUndefined();
  });

  it('should handle edge case: line 1 (no lines before)', async () => {
    const result = makeResult([{ filePath: 'src/app.ts', line: 1 }]);
    const readFile = vi.fn().mockResolvedValue(fileContent);

    const enriched = await enrichResultWithCodeContext(result, readFile);

    const context = enriched.aspects[0]?.issues[0]?.codeContext;
    expect(context).toBeDefined();
    expect(context?.lines[0]?.lineNumber).toBe(1);
    expect(context?.lines[0]?.isIssueLine).toBe(true);
    expect(context?.lines).toHaveLength(4); // lines 1-4
  });

  it('should handle edge case: last line (no lines after)', async () => {
    const result = makeResult([{ filePath: 'src/app.ts', line: 10 }]);
    const readFile = vi.fn().mockResolvedValue(fileContent);

    const enriched = await enrichResultWithCodeContext(result, readFile);

    const context = enriched.aspects[0]?.issues[0]?.codeContext;
    expect(context).toBeDefined();
    const lastLine = context?.lines.at(-1);
    expect(lastLine?.lineNumber).toBe(10);
    expect(lastLine?.isIssueLine).toBe(true);
    expect(context?.lines).toHaveLength(4); // lines 7-10
  });

  it('should mark only the issue line with isIssueLine', async () => {
    const result = makeResult([{ filePath: 'src/app.ts', line: 6 }]);
    const readFile = vi.fn().mockResolvedValue(fileContent);

    const enriched = await enrichResultWithCodeContext(result, readFile);

    const context = enriched.aspects[0]?.issues[0]?.codeContext;
    expect(context).toBeDefined();
    const issueLines = context?.lines.filter((line) => line.isIssueLine) ?? [];
    expect(issueLines).toHaveLength(1);
    expect(issueLines[0]?.lineNumber).toBe(6);
  });

  it('should support custom contextLines option', async () => {
    const result = makeResult([{ filePath: 'src/app.ts', line: 5 }]);
    const readFile = vi.fn().mockResolvedValue(fileContent);

    const enriched = await enrichResultWithCodeContext(result, readFile, 1);

    const context = enriched.aspects[0]?.issues[0]?.codeContext;
    expect(context).toBeDefined();
    expect(context?.lines).toHaveLength(3); // lines 4-6
    expect(context?.lines[0]?.lineNumber).toBe(4);
    expect(context?.lines[2]?.lineNumber).toBe(6);
  });

  it('should skip issue when line exceeds file length', async () => {
    const result = makeResult([{ filePath: 'src/app.ts', line: 999 }]);
    const readFile = vi.fn().mockResolvedValue(fileContent);

    const enriched = await enrichResultWithCodeContext(result, readFile);

    expect(enriched.aspects[0]?.issues[0]?.codeContext).toBeUndefined();
  });

  it('should preserve existing issue fields', async () => {
    const result = makeResult([{ filePath: 'src/app.ts', line: 4, snippet: 'const x = 1;' }]);
    const readFile = vi.fn().mockResolvedValue(fileContent);

    const enriched = await enrichResultWithCodeContext(result, readFile);

    const issue = enriched.aspects[0]?.issues[0];
    expect(issue?.snippet).toBe('const x = 1;');
    expect(issue?.message).toBe('test issue');
    expect(issue?.severity).toBe('medium');
    expect(issue?.codeContext).toBeDefined();
  });
});
