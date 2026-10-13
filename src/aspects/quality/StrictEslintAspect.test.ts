import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { StrictEslintAspect } from './StrictEslintAspect';
import { type AuditContext } from '../../types';
import * as dockerUtilities from '../../utils/docker';

vi.mock('../../utils/docker', () => ({
  ensureDockerImage: vi.fn(),
  runDockerContainer: vi.fn(),
}));

describe('StrictEslintAspect', () => {
  const aspect = new StrictEslintAspect();
  const temporaryDirectories: Array<string> = [];

  const createProject = async (
    files: Record<string, string>,
    overrides: Partial<AuditContext> = {},
  ): Promise<AuditContext> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'strict-eslint-aspect-'));
    temporaryDirectories.push(projectRoot);
    for (const [relativePath, content] of Object.entries(files)) {
      const absolutePath = path.join(projectRoot, relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, content);
    }
    return {
      projectRoot,
      files: Object.keys(files),
      getChangedFiles: async () => [],
      ...overrides,
    } as unknown as AuditContext;
  };

  const mockEslintResult = (
    filePath: string,
    messages: ReadonlyArray<{ readonly ruleId: string; readonly severity: number }>,
  ): void => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify([
        {
          filePath,
          messages: messages.map((message) => ({
            ...message,
            message: `Violation of ${message.ruleId}`,
            line: 1,
            column: 7,
          })),
          errorCount: messages.filter((message) => message.severity === 2).length,
          warningCount: messages.filter((message) => message.severity === 1).length,
        },
      ]),
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  it('reports every ESLint message with the offending source line', async () => {
    const context = await createProject({
      'src/bad.ts': 'const x: any = 1;\n',
      'src/other.ts': 'export const y = 2;\n',
    });
    mockEslintResult('/project/src/bad.ts', [
      { ruleId: '@typescript-eslint/no-explicit-any', severity: 2 },
      { ruleId: 'id-length', severity: 1 },
    ]);

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]).toMatchObject({
      severity: 'medium',
      message: '[Strict] Violation of @typescript-eslint/no-explicit-any',
      filePath: 'src/bad.ts',
      line: 1,
    });
    expect(result.issues[0]?.details).toContain('Code: `const x: any = 1;`');
    expect(result.issues[1]?.severity).toBe('low');
    // Two lintable files: (3 + 1) weighted points / 2 files * 2 = 4 deducted
    expect(result.score).toBe(96);
    expect(result.summary).toContain('Found 2 strict lint issues across 2 files');
  });

  it('passes a clean project', async () => {
    const context = await createProject({ 'src/clean.ts': 'export const answer = 42;\n' });
    mockEslintResult('/project/src/clean.ts', []);

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toBe('Passed strict audit.');
  });

  it('only counts changed files for density in pull request mode', async () => {
    const context = await createProject(
      { 'src/bad.ts': 'const x: any = 1;\n', 'src/untouched.ts': 'export const y = 2;\n' },
      { isPullRequestMode: true },
    );
    const changedFile = path.join(context.projectRoot, 'src/bad.ts');
    const pullRequestContext = {
      ...context,
      getChangedFiles: async () => [changedFile, path.join(context.projectRoot, 'README.md')],
    } as unknown as AuditContext;
    mockEslintResult('/project/src/bad.ts', [
      { ruleId: '@typescript-eslint/no-explicit-any', severity: 2 },
    ]);

    const result = await aspect.run(pullRequestContext);

    expect(result.issues).toHaveLength(1);
    // One lintable changed file: 3 weighted points * 2 = 6 deducted
    expect(result.score).toBe(94);
  });

  it('returns a no-issues result when only unchanged files have findings in pull request mode', async () => {
    const context = await createProject(
      { 'src/bad.ts': 'const x: any = 1;\n' },
      { isPullRequestMode: true, getChangedFiles: async () => ['/elsewhere/src/other.ts'] },
    );
    mockEslintResult('/project/src/bad.ts', [
      { ruleId: '@typescript-eslint/no-explicit-any', severity: 2 },
    ]);

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.summary).toBe('No strict lint issues in changed files.');
  });

  it('returns a failed result when the ESLint output cannot be parsed', async () => {
    const context = await createProject({});
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue('not json');

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.summary).toBe('Failed to run strict ESLint check.');
  });
});
