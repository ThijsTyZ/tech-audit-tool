import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { ReactEslintAspect } from './ReactEslintAspect';
import { type AuditContext } from '../../types';
import * as dockerUtilities from '../../utils/docker';

vi.mock('../../utils/docker', () => ({
  ensureDockerImage: vi.fn(),
  runDockerContainer: vi.fn(),
}));

describe('ReactEslintAspect', () => {
  const aspect = new ReactEslintAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string> = {},
    overrides: Partial<AuditContext> = {},
  ): AuditContext =>
    ({
      projectRoot: '/nonexistent-react-project',
      files,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => filePath in fileContentMap,
      getChangedFiles: async () => [],
      ...overrides,
    }) as unknown as AuditContext;

  const eslintOutput = (
    messages: Array<{ ruleId: string | null; severity: number; message: string }>,
  ): string =>
    JSON.stringify([
      {
        filePath: '/project/src/App.tsx',
        messages: messages.map((message) => ({ ...message, line: 3, column: 5 })),
        errorCount: 0,
        warningCount: 0,
      },
    ]);

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('skips the analysis when the project uses no React', async () => {
    const context = mockContext(['src/index.ts'], {
      'package.json': JSON.stringify({ dependencies: { express: '^4.0.0' } }),
    });

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toContain('React not found');
    expect(dockerUtilities.runDockerContainer).not.toHaveBeenCalled();
  });

  it('detects React from a react dependency in package.json', async () => {
    const context = mockContext(['src/index.ts'], {
      'package.json': JSON.stringify({ devDependencies: { react: '^19.0.0' } }),
    });
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue('[]');

    const result = await aspect.run(context);

    expect(dockerUtilities.runDockerContainer).toHaveBeenCalledOnce();
    expect(result.score).toBe(100);
    expect(result.summary).toBe('No React ESLint issues found.');
  });

  it('reports react, react-hooks and jsx-a11y findings and ignores unrelated rules', async () => {
    const context = mockContext(['src/App.tsx']);
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      eslintOutput([
        { ruleId: 'react-hooks/rules-of-hooks', severity: 2, message: 'Hook called conditionally' },
        { ruleId: 'jsx-a11y/alt-text', severity: 1, message: 'img needs alt text' },
        { ruleId: 'no-console', severity: 2, message: 'Unexpected console statement' },
      ]),
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]).toMatchObject({
      severity: 'medium',
      message: '[React] Hook called conditionally',
      filePath: 'src/App.tsx',
      line: 3,
    });
    expect(result.issues[1]?.severity).toBe('low');
    expect(result.score).toBe(96);
  });

  it('returns a failed result when the ESLint output cannot be parsed', async () => {
    const context = mockContext(['src/App.tsx']);
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue('not json');

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.summary).toBe('React ESLint Analysis failed.');
  });

  it('keeps issues in changed files in pull request mode', async () => {
    const context = mockContext(
      ['src/App.tsx'],
      {},
      {
        isPullRequestMode: true,
        getChangedFiles: async () => ['/nonexistent-react-project/src/App.tsx'],
      },
    );
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      eslintOutput([{ ruleId: 'react/no-danger', severity: 2, message: 'Avoid danger' }]),
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(1);
    expect(result.score).toBe(98);
  });

  it('drops issues in unchanged files in pull request mode', async () => {
    const context = mockContext(
      ['src/App.tsx'],
      {},
      {
        isPullRequestMode: true,
        getChangedFiles: async () => ['/nonexistent-react-project/src/Other.tsx'],
      },
    );
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      eslintOutput([{ ruleId: 'react/no-danger', severity: 2, message: 'Avoid danger' }]),
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });
});
