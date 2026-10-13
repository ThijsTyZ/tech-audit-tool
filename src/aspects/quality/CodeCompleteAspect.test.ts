import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { CodeCompleteAspect } from './CodeCompleteAspect';
import { type AuditContext } from '../../types';
import * as dockerUtilities from '../../utils/docker';

vi.mock('../../utils/docker', () => ({
  ensureDockerImage: vi.fn(),
  runDockerContainer: vi.fn(),
}));

describe('CodeCompleteAspect', () => {
  const aspect = new CodeCompleteAspect();
  const temporaryDirectories: Array<string> = [];

  const createProject = async (files: Record<string, string>): Promise<AuditContext> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'code-complete-aspect-'));
    temporaryDirectories.push(projectRoot);
    for (const [relativePath, content] of Object.entries(files)) {
      const absolutePath = path.join(projectRoot, relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, content);
    }
    return { projectRoot, files: Object.keys(files) } as unknown as AuditContext;
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  it('reports code-complete findings with rule-specific recommendations', async () => {
    const context = await createProject({ 'src/report.ts': 'export const a = 1;\n' });
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify([
        {
          filePath: '/project/src/report.ts',
          messages: [
            {
              ruleId: 'code-complete/no-boolean-params',
              severity: 2,
              message: 'Avoid boolean parameters',
              line: 1,
              column: 1,
            },
            {
              ruleId: 'code-complete/enforce-meaningful-names',
              severity: 1,
              message: 'Name "data" is too generic',
              line: 1,
              column: 14,
            },
            {
              ruleId: 'no-console',
              severity: 2,
              message: 'Unexpected console statement',
              line: 1,
              column: 1,
            },
          ],
        },
      ]),
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]).toMatchObject({
      severity: 'high',
      message: '[Code Complete] Avoid boolean parameters',
      filePath: 'src/report.ts',
      line: 1,
    });
    expect(result.issues[0]?.recommendation).toContain('configuration object');
    expect(result.issues[1]?.severity).toBe('medium');
    expect(result.issues[1]?.recommendation).toContain('descriptive names');
    // One lintable file: (5 + 2) weighted points * 1.5 = 10.5 deducted
    expect(result.score).toBe(89.5);
  });

  it('returns a perfect score for a clean project', async () => {
    const context = await createProject({ 'src/clean.ts': 'export const answer = 42;\n' });
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify([{ filePath: '/project/src/clean.ts', messages: [] }]),
    );

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toBe('No architectural issues found.');
  });

  it('returns a failed result when the ESLint output cannot be parsed', async () => {
    const context = await createProject({});
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue('not json');

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.summary).toBe('Code Complete analysis failed.');
  });
});
