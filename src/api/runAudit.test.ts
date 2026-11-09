import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Imports only from the package entry point, like a library consumer would.
import * as publicApi from '../index';
import { runAudit, type AuditResult, type RunAuditOptions } from '../index';

const dockerStatus = vi.hoisted(() => ({ unavailableReason: undefined as string | undefined }));

vi.mock('../utils/docker', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDockerUnavailableReason: (): string | undefined => dockerStatus.unavailableReason,
}));

describe('runAudit (public API)', () => {
  let projectPath: string;

  beforeEach(async () => {
    projectPath = await mkdtemp(path.join(os.tmpdir(), 'run-audit-'));
    await writeFile(
      path.join(projectPath, 'package.json'),
      JSON.stringify({ name: 'api-fixture', version: '1.0.0' }),
    );
    await writeFile(
      path.join(projectPath, 'index.js'),
      '// TODO: replace this stub\n// FIXME: handle errors\nexport const value = 1;\n',
    );
  });

  afterEach(async () => {
    await rm(projectPath, { recursive: true, force: true });
  });

  const audit = (options: Omit<RunAuditOptions, 'projectPath'> = {}): Promise<AuditResult> =>
    runAudit({ projectPath, aspectIds: ['todo-comments'], ...options });

  it('returns the audit result of the selected aspects', async () => {
    const result = await audit();

    expect(result.projectName).toBe('api-fixture');
    expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual(['todo-comments']);
    expect(result.overallScore).toBeGreaterThanOrEqual(0);
    expect(result.overallScore).toBeLessThanOrEqual(100);
    expect(result.aspects[0]?.issues.map((issue) => issue.severity).toSorted()).toEqual([
      'low',
      'medium',
    ]);
    expect(result.isPullRequestMode).toBe(false);
    expect(result.techDebt).toBeDefined();
    expect(result.skippedAspects).toBeUndefined();
  });

  describe('without Docker', () => {
    beforeEach(() => {
      dockerStatus.unavailableReason = 'Docker is not installed';
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    });

    afterEach(() => {
      dockerStatus.unavailableReason = undefined;
      vi.restoreAllMocks();
    });

    it('skips the Docker-based aspects with the reason and leaves them out of the score', async () => {
      const result = await audit({ aspectIds: ['todo-comments', 'strict-eslint'] });

      expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual(['todo-comments']);
      expect(result.skippedAspects).toEqual([
        {
          aspectId: 'strict-eslint',
          aspectName: 'Strict ESLint Audit',
          reason: 'Docker is not installed',
        },
      ]);
      expect(result.overallScore).toBe(result.aspects[0]?.score);
    });

    it('fails when every selected aspect needs Docker', async () => {
      await expect(audit({ aspectIds: ['strict-eslint'] })).rejects.toThrow(
        'every selected aspect needs Docker',
      );
    });
  });

  it('writes nothing into the project by default', async () => {
    await audit();

    const entries = await readdir(projectPath);

    expect(entries.toSorted((left, right) => left.localeCompare(right))).toEqual([
      'index.js',
      'package.json',
    ]);
  });

  it('writes the result cache only when asked to', async () => {
    await audit({ shouldUseCache: true });

    expect(await readdir(projectPath)).toContain('.techaudit-cache.json');
  });

  it('rejects unknown aspect ids', async () => {
    await expect(audit({ aspectIds: ['no-such-aspect'] })).rejects.toThrow(
      'Unknown or unavailable aspect id(s): no-such-aspect',
    );
  });

  it('applies config overrides on top of .techauditrc.json', async () => {
    await writeFile(
      path.join(projectPath, '.techauditrc.json'),
      JSON.stringify({ aspects: { disabled: ['typescript'] } }),
    );

    const result = await audit({
      aspectIds: ['todo-comments', 'typescript'],
      config: { aspects: { disabled: ['todo-comments'] } },
    });

    expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual(['typescript']);
  });

  it('applies the confidence gate unless suppressions are turned off', async () => {
    const config = { gate: { minConfidence: 'high' as const } };

    const gated = await audit({ config });
    const ungated = await audit({ config, shouldApplySuppressions: false });

    expect(gated.aspects[0]?.issues).toEqual([]);
    expect(ungated.aspects[0]?.issues).toHaveLength(2);
    expect(gated.overallScore).toBe(ungated.overallScore);
  });

  it('analyzes the SBOM without writing it unless the config opts in', async () => {
    await writeFile(
      path.join(projectPath, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { 'node_modules/react': { version: '18.2.0', license: 'MIT' } },
      }),
    );

    const result = await audit({ aspectIds: ['sbom'] });

    expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual(['sbom']);
    expect(await readdir(projectPath)).not.toContain('.techaudit-sbom.json');

    await audit({ aspectIds: ['sbom'], config: { sbom: { enabled: true } } });

    expect(await readdir(projectPath)).toContain('.techaudit-sbom.json');
  });

  it('maps changed files of a pull-request audit below the git root', async () => {
    const git = (...gitArguments: Array<string>): void => {
      execFileSync('git', gitArguments, { cwd: projectPath, stdio: 'ignore' });
    };
    const appPath = path.join(projectPath, 'packages', 'app');
    await mkdir(appPath, { recursive: true });
    await writeFile(path.join(appPath, 'package.json'), JSON.stringify({ name: 'app' }));
    await writeFile(path.join(appPath, 'index.js'), 'export const value = 1;\n');
    git('init', '--quiet', '--initial-branch=main');
    git('add', '.');
    git(
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--quiet',
      '-m',
      'base',
    );
    await writeFile(path.join(appPath, 'index.js'), '// TODO: changed\nexport const value = 2;\n');
    git('add', '.');
    git(
      '-c',
      'user.name=test',
      '-c',
      'user.email=test@example.com',
      'commit',
      '--quiet',
      '-m',
      'change',
    );

    const result = await runAudit({
      projectPath: appPath,
      aspectIds: ['todo-comments'],
      pullRequestBase: 'HEAD~1',
    });

    expect(result.isPullRequestMode).toBe(true);
    expect(result.filesScanned).toEqual(['index.js']);
  });

  it('keeps the documented entry points exported', () => {
    expect(Object.keys(publicApi)).toEqual(
      expect.arrayContaining([
        'runAudit',
        'runLiveDiagnostics',
        'getAvailableAspects',
        'loadConfig',
        'AuditRunner',
        'FileSystemAuditContext',
        'AnthropicService',
        'OpenAiService',
        'OllamaService',
      ]),
    );
  });
});
