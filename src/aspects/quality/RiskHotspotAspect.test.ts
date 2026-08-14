import { describe, it, expect } from 'vitest';

import { RiskHotspotAspect } from './RiskHotspotAspect';
import { type AuditContext } from '../../types';

const complexFileContent = [
  'export function complexFunction(a, b, c, d) {',
  '  if (a) {',
  '    for (let i = 0; i < b; i++) {',
  '      if (c && d) {',
  '        while (i < 10) {',
  '          i++;',
  '        }',
  '      } else if (b) {',
  '        switch (a) {',
  '          case 1:',
  '            break;',
  '          case 2:',
  '            break;',
  '          default:',
  '            break;',
  '        }',
  '      }',
  '    }',
  '  }',
  '  try {',
  '    return a || b;',
  '  } catch (error) {',
  '    console.log(error);',
  '  }',
  '  return a ?? b;',
  '}',
].join('\n');

const simpleFileContent = ['export function add(a, b) {', '  return a + b;', '}'].join('\n');

interface MockContextOptions {
  readonly isPullRequestMode?: boolean;
  readonly changedFiles?: ReadonlyArray<string>;
  readonly totalCommitsInWindow?: number;
}

describe('RiskHotspotAspect', () => {
  const aspect = new RiskHotspotAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
    gitLogOutput: string,
    options: MockContextOptions = {},
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: options.isPullRequestMode ?? false,
      readFile: async (path: string) => fileContentMap[path] ?? '',
      fileExists: async (path: string) => Boolean(fileContentMap[path]),
      getChangedFiles: async () => options.changedFiles ?? [],
      getDiff: async () => '',
      execCommandWithArgs: async (_command: string, commandArguments: ReadonlyArray<string>) => {
        if (commandArguments.includes('rev-list')) {
          return (options.totalCommitsInWindow ?? 10).toString();
        }
        return gitLogOutput;
      },
    }) as unknown as AuditContext;

  it('flags a file that is both frequently changed and highly complex', async () => {
    const gitLogLines = [
      ...Array.from({ length: 10 }, () => 'src/complex.ts'),
      'src/simple.ts',
    ].join('\n');

    const context = mockContext(
      ['src/complex.ts', 'src/simple.ts'],
      {
        'src/complex.ts': complexFileContent,
        'src/simple.ts': simpleFileContent,
      },
      gitLogLines,
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.filePath).toBe('src/complex.ts');
    expect(result.score).toBeLessThan(100);
  });

  it('does not flag files that are only churned or only complex, not both', async () => {
    const gitLogLines = Array.from({ length: 10 }, () => 'src/churned.ts').join('\n');

    const context = mockContext(
      ['src/churned.ts', 'src/complex-but-stable.ts'],
      {
        'src/churned.ts': simpleFileContent,
        'src/complex-but-stable.ts': complexFileContent,
      },
      gitLogLines,
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });

  it('returns a neutral score when no git history is available', async () => {
    const context = mockContext(
      ['src/complex.ts'],
      { 'src/complex.ts': complexFileContent },
      'fatal: not a git repository',
      { totalCommitsInWindow: 0 },
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });

  it('in PR mode, only reports hotspots the PR actually touches', async () => {
    const gitLogLines = [
      ...Array.from({ length: 10 }, () => 'src/complex.ts'),
      ...Array.from({ length: 10 }, () => 'src/other-complex.ts'),
      'src/simple.ts',
    ].join('\n');

    const context = mockContext(
      ['src/complex.ts', 'src/other-complex.ts', 'src/simple.ts'],
      {
        'src/complex.ts': complexFileContent,
        'src/other-complex.ts': complexFileContent,
        'src/simple.ts': simpleFileContent,
      },
      gitLogLines,
      { isPullRequestMode: true, changedFiles: ['src/complex.ts'] },
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.filePath).toBe('src/complex.ts');
    expect(result.summary).toContain('touched by this PR');
  });

  it('discloses truncated churn data when the commit window exceeds the scan cap', async () => {
    const gitLogLines = [
      ...Array.from({ length: 10 }, () => 'src/complex.ts'),
      'src/simple.ts',
    ].join('\n');

    const context = mockContext(
      ['src/complex.ts', 'src/simple.ts'],
      {
        'src/complex.ts': complexFileContent,
        'src/simple.ts': simpleFileContent,
      },
      gitLogLines,
      { totalCommitsInWindow: 5000 },
    );

    const result = await aspect.run(context);

    expect(result.details).toContain('truncated');
  });
});
