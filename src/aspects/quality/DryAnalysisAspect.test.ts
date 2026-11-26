import { describe, it, expect } from 'vitest';

import { DryAnalysisAspect } from './DryAnalysisAspect';
import { type AspectId, type AuditContext } from '../../types';
import { computeIssueFingerprint } from '../../utils/issueFingerprint';

describe('DryAnalysisAspect', () => {
  const aspect = new DryAnalysisAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('should detect duplicated glob calls across files', async () => {
    const globCall = "const files = await fastGlob(['**/*.{js,ts,jsx,tsx}']);";
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': globCall,
      'src/fileB.ts': globCall,
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.message).toContain('Duplicated call pattern');
  });

  it('should detect duplicated exec calls across files', async () => {
    const execCall = 'const output = execSync("npx eslint --format json");';
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts', 'src/fileC.ts'], {
      'src/fileA.ts': execCall,
      'src/fileB.ts': execCall,
      'src/fileC.ts': execCall,
    });

    const result = await aspect.run(context);
    expect(result.score).toBeLessThan(100);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.severity).toBe('low');
  });

  it('should not flag calls in a single file', async () => {
    const context = mockContext(['src/fileA.ts'], {
      'src/fileA.ts': [
        "const a = await fastGlob(['**/*.ts']);",
        "const b = await fastGlob(['**/*.ts']);",
      ].join('\n'),
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should not flag different calls', async () => {
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': "const a = await fastGlob(['**/*.ts']);",
      'src/fileB.ts': "const b = await fastGlob(['**/*.css']);",
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should skip comment lines', async () => {
    const globCall = "// const files = await fastGlob(['**/*.ts']);";
    const context = mockContext(['src/fileA.ts', 'src/fileB.ts'], {
      'src/fileA.ts': globCall,
      'src/fileB.ts': globCall,
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should return clean result for no files', async () => {
    const context = mockContext([], {});

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  it('should ignore test files', async () => {
    const globCall = "const files = await fastGlob(['**/*.ts']);";
    const context = mockContext(['src/fileA.ts', 'src/fileA.test.ts'], {
      'src/fileA.ts': globCall,
      'src/fileA.test.ts': globCall,
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
  });

  describe('intra-file structural similarity', () => {
    it('should detect structurally similar functions with different variable names', async () => {
      const code = [
        'function extractNames(items) {',
        '  const results = [];',
        '  for (const item of items) {',
        '    const name = item.name;',
        '    if (name) {',
        '      results.push(name);',
        '    }',
        '  }',
        '  return results;',
        '}',
        '',
        'function extractValues(entries) {',
        '  const output = [];',
        '  for (const entry of entries) {',
        '    const value = entry.value;',
        '    if (value) {',
        '      output.push(value);',
        '    }',
        '  }',
        '  return output;',
        '}',
      ].join('\n');

      const context = mockContext(['src/extract.ts'], {
        'src/extract.ts': code,
      });

      const result = await aspect.run(context);
      expect(result.issues.some((issue) => issue.message.includes('Structurally similar'))).toBe(
        true,
      );
    });

    it('keeps the issue fingerprint when lines are inserted above the functions', async () => {
      const code = [
        'function extractNames(items) {',
        '  const results = [];',
        '  for (const item of items) {',
        '    if (item.name) {',
        '      results.push(item.name);',
        '    }',
        '  }',
        '  return results;',
        '}',
        '',
        'function extractValues(entries) {',
        '  const output = [];',
        '  for (const entry of entries) {',
        '    if (entry.value) {',
        '      output.push(entry.value);',
        '    }',
        '  }',
        '  return output;',
        '}',
      ].join('\n');
      const similarityFingerprints = async (content: string): Promise<Array<string>> => {
        const result = await aspect.run(
          mockContext(['src/extract.ts'], { 'src/extract.ts': content }),
        );
        return result.issues
          .filter((issue) => issue.message.includes('Structurally similar'))
          .map((issue) => computeIssueFingerprint('dry-analysis' as AspectId, issue));
      };

      const before = await similarityFingerprints(code);
      const after = await similarityFingerprints(`// header\n// another line\n\n${code}`);

      expect(before).toHaveLength(1);
      expect(after).toEqual(before);
    });

    it('should not flag genuinely different functions', async () => {
      const code = [
        'function processData(items) {',
        '  const results = [];',
        '  for (const item of items) {',
        '    const value = item.value;',
        '    if (value > 10) {',
        '      results.push(value * 2);',
        '    }',
        '  }',
        '  return results;',
        '}',
        '',
        'function formatOutput(config) {',
        String.raw`  const lines = config.split("\n");`,
        '  return lines',
        '    .filter(Boolean)',
        '    .map((line) => line.trim())',
        '    .join("; ");',
        '}',
      ].join('\n');

      const context = mockContext(['src/different.ts'], {
        'src/different.ts': code,
      });

      const result = await aspect.run(context);
      const hasSimilarity = result.issues.some((issue) =>
        issue.message.includes('Structurally similar'),
      );
      expect(hasSimilarity).toBe(false);
    });

    it('should ignore functions shorter than 5 lines', async () => {
      const code = [
        'function getA(x) {',
        '  return x.a;',
        '}',
        '',
        'function getB(y) {',
        '  return y.b;',
        '}',
      ].join('\n');

      const context = mockContext(['src/getters.ts'], {
        'src/getters.ts': code,
      });

      const result = await aspect.run(context);
      const hasSimilarity = result.issues.some((issue) =>
        issue.message.includes('Structurally similar'),
      );
      expect(hasSimilarity).toBe(false);
    });
  });
});
