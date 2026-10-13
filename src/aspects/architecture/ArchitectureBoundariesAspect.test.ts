import { beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { ArchitectureBoundariesAspect } from './ArchitectureBoundariesAspect';
import { type AuditContext } from '../../types';
import * as dockerUtilities from '../../utils/docker';

vi.mock('../../utils/docker', () => ({
  ensureDockerImage: vi.fn(),
  runDockerContainer: vi.fn(),
}));

describe('ArchitectureBoundariesAspect', () => {
  const aspect = new ArchitectureBoundariesAspect();

  const context = {
    projectRoot: '/nonexistent-boundaries-project',
    files: [],
  } as unknown as AuditContext;

  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  it('reports boundary violations from eslint-plugin-boundaries', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue(
      JSON.stringify([
        {
          filePath: '/project/src/utils/format.ts',
          messages: [
            {
              ruleId: 'boundaries/element-types',
              severity: 2,
              message: 'utils is not allowed to import components',
              line: 2,
              column: 1,
            },
            {
              ruleId: 'boundaries/no-unknown',
              severity: 1,
              message: 'Importing unknown elements is not allowed',
              line: 4,
              column: 1,
            },
            {
              ruleId: 'no-console',
              severity: 2,
              message: 'Unexpected console statement',
              line: 6,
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
      message: '[Architecture] utils is not allowed to import components',
      filePath: 'src/utils/format.ts',
      line: 2,
    });
    expect(result.issues[0]?.recommendation).toContain('lower-level layer');
    expect(result.issues[1]?.severity).toBe('medium');
    expect(result.score).toBe(90);
  });

  it('passes the layer definitions to ESLint as settings', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue('[]');

    await aspect.run(context);

    const environmentVariables = (dockerUtilities.runDockerContainer as Mock).mock.calls[0]?.[2] as
      | Record<string, string>
      | undefined;
    const settings = JSON.parse(environmentVariables?.['ESLINT_SETTINGS'] ?? '{}') as Record<
      string,
      ReadonlyArray<{ readonly type: string }>
    >;
    expect(settings['boundaries/elements']?.map((element) => element.type)).toContain('components');
  });

  it('returns a perfect score when no violations are found', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockReturnValue('[]');

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toBe('No architectural boundary violations found.');
  });

  it('returns a failed result when Docker fails', async () => {
    (dockerUtilities.runDockerContainer as Mock).mockImplementationOnce(() => {
      throw new Error('docker not running');
    });

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.details).toBe('docker not running');
  });
});
