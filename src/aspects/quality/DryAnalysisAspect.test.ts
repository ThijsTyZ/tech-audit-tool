import { describe, it, expect } from 'vitest';

import { DryAnalysisAspect } from './DryAnalysisAspect';
import { type AuditContext } from '../../types';

describe('DryAnalysisAspect', () => {
  const aspect = new DryAnalysisAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPrMode: false,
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
});
