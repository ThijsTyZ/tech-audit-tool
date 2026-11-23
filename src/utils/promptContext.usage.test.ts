import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Guards the prompt-injection hardening: every AI aspect (and the fix suggester, whose output
 * ends up in fix PRs) must build its prompt through the shared delimiting helper, so audited
 * content is wrapped as untrusted data and the system prompt carries the matching policy.
 */
describe('AI prompts use the untrusted-data helper', () => {
  const repositoryRoot = path.resolve(__dirname, '../..');
  const aiCallPattern = /\.generate\(|runChunkedAiAnalysis[<(]|requestAiJson[<(]/;

  const findAiCallers = (): ReadonlyArray<string> => {
    const aspectFiles = fs
      .readdirSync(path.join(repositoryRoot, 'src/aspects'), { recursive: true, encoding: 'utf8' })
      .filter((entry) => entry.endsWith('.ts') && !entry.endsWith('.test.ts'))
      .map((entry) => path.join('src/aspects', entry));
    return [...aspectFiles, 'src/core/FixSuggester.ts'].filter((file) =>
      aiCallPattern.test(fs.readFileSync(path.join(repositoryRoot, file), 'utf8')),
    );
  };

  const aiCallers = findAiCallers();

  it('finds the AI aspects', () => {
    expect(aiCallers.length).toBeGreaterThanOrEqual(8);
  });

  it.each(aiCallers)('%s wraps audited content and adds the policy', (file) => {
    const source = fs.readFileSync(path.join(repositoryRoot, file), 'utf8');

    expect(source).toContain('wrapUntrustedData(');
    // A runChunkedAiAnalysis caller passes a system prompt built at module level.
    expect(source).toContain('withUntrustedDataPolicy(');
  });
});
