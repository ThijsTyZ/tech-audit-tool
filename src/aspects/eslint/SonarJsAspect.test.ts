import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { SonarJsAspect } from './SonarJsAspect';
import { type AuditContext } from '../../types';
import * as dockerUtilities from '../../utils/docker';

vi.mock('../../utils/docker', () => ({
  ensureDockerImage: vi.fn(),
  runDockerContainer: vi.fn(),
}));

interface MessageFixture {
  readonly ruleId: string | null;
  readonly severity: number;
  readonly message: string;
  readonly line: number;
}

describe('SonarJsAspect', () => {
  const aspect = new SonarJsAspect();
  const temporaryDirectories: Array<string> = [];

  const createProject = async (
    files: Record<string, string>,
    overrides: Partial<AuditContext> = {},
  ): Promise<AuditContext> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'sonarjs-aspect-'));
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

  const mockEslintMessages = (messages: ReadonlyArray<MessageFixture>): void => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify([
        {
          filePath: '/project/src/service.ts',
          messages: messages.map((message) => ({ ...message, column: 1 })),
          errorCount: 0,
          warningCount: 0,
        },
      ]),
    );
  };

  const serviceSource = [
    "import { execSync } from 'node:child_process';",
    "execSync('git status');",
    "execSync('git log ' + branch);",
    'if (a === a) { run(); }',
  ].join('\n');

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  it('classifies defect, security and cognitive-complexity findings by severity', async () => {
    const context = await createProject({ 'src/service.ts': serviceSource });
    mockEslintMessages([
      {
        ruleId: 'sonarjs/no-identical-expressions',
        severity: 1,
        message: 'Identical sub-expressions',
        line: 4,
      },
      { ruleId: 'sonarjs/os-command', severity: 1, message: 'Make sure this is safe', line: 3 },
      {
        ruleId: 'sonarjs/cognitive-complexity',
        severity: 1,
        message:
          'Refactor this function to reduce its Cognitive Complexity from 45 to the 15 allowed.',
        line: 1,
      },
      { ruleId: 'sonarjs/no-small-switch', severity: 1, message: 'Use if', line: 1 },
    ]);

    const result = await aspect.run(context);

    expect(result.issues.map((issue) => issue.severity)).toEqual([
      'high',
      'high',
      'critical',
      'low',
    ]);
    expect(result.issues[0]).toMatchObject({
      message: '[SonarJS] Identical sub-expressions',
      filePath: 'src/service.ts',
      line: 4,
    });
    expect(result.issues[0]?.details).toContain('Code: `if (a === a) { run(); }`');
    // One file: (3 + 3 + 4 + 1) weighted points * 2.5 = 27.5 deducted
    expect(result.score).toBe(72.5);
  });

  it('suppresses os-command findings on calls with a hardcoded string literal', async () => {
    const context = await createProject({ 'src/service.ts': serviceSource });
    mockEslintMessages([
      { ruleId: 'sonarjs/os-command', severity: 1, message: 'Make sure this is safe', line: 2 },
    ]);

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });

  it('ignores non-sonarjs rules, parsing errors and duplicate findings', async () => {
    const context = await createProject({ 'src/service.ts': serviceSource });
    mockEslintMessages([
      { ruleId: 'no-console', severity: 2, message: 'Unexpected console', line: 1 },
      { ruleId: null, severity: 2, message: 'Parsing error: Unexpected token', line: 1 },
      {
        ruleId: null,
        severity: 1,
        message:
          'File was included by allowDefaultProject but also was found in the project service',
        line: 0,
      },
      { ruleId: 'sonarjs/no-small-switch', severity: 2, message: 'Use if', line: 1 },
      { ruleId: 'sonarjs/no-small-switch', severity: 2, message: 'Use if', line: 1 },
    ]);

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.severity).toBe('medium');
  });

  it('returns a perfect score for a clean project', async () => {
    const context = await createProject({ 'src/service.ts': 'export const ok = true;\n' });
    mockEslintMessages([]);

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toBe('No SonarJS issues found.');
  });

  it('drops issues in unchanged files in pull request mode', async () => {
    const context = await createProject(
      { 'src/service.ts': serviceSource },
      { isPullRequestMode: true, getChangedFiles: async () => ['/elsewhere/src/other.ts'] },
    );
    mockEslintMessages([
      { ruleId: 'sonarjs/no-small-switch', severity: 2, message: 'Use if', line: 1 },
    ]);

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.summary).toBe('No SonarJS issues in changed files.');
  });

  it('returns a failed result when the ESLint output cannot be parsed', async () => {
    const context = await createProject({});
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue('not json');

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.summary).toBe('Error: SonarJS analysis failed.');
  });
});
