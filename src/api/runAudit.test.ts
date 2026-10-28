import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

// Imports only from the package entry point, like a library consumer would.
import * as publicApi from '../index';
import { runAudit, type AuditResult, type RunAuditOptions } from '../index';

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
