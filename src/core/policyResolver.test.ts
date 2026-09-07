import fs from 'node:fs/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AuditConfig } from '../types';
import { resolveLayeredConfig } from './policyResolver';

vi.mock('node:fs/promises');

const mockFs = vi.mocked(fs);

/**
 * Wires the mocked `fs` up to an in-memory map of absolute path → JSON content.
 * `fs.access` resolves only for known paths; `fs.readFile` returns the stored
 * content as a Buffer.
 */
function mountFiles(files: Readonly<Record<string, unknown>>): void {
  mockFs.access.mockImplementation(async (target) => {
    if (Object.hasOwn(files, target as string)) {
      return undefined;
    }
    const error = new Error('ENOENT') as Error & { code: string };
    error.code = 'ENOENT';
    throw error;
  });
  mockFs.readFile.mockImplementation(async (target) => {
    const content = files[target as string];
    if (content === undefined) {
      const error = new Error('ENOENT') as Error & { code: string };
      error.code = 'ENOENT';
      throw error;
    }
    return Buffer.from(JSON.stringify(content));
  });
}

describe('resolveLayeredConfig', () => {
  beforeEach(() => {
    mockFs.access.mockReset();
    mockFs.readFile.mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the config unchanged when there is no "extends"', async () => {
    const raw: AuditConfig = { thresholds: { overall: 80 } };

    const resolved = await resolveLayeredConfig(raw, '/project/.techauditrc.json', '/project');

    expect(resolved).toEqual({ thresholds: { overall: 80 } });
  });

  it('merges an org policy with the repo file winning on conflicts', async () => {
    mountFiles({
      '/project/org-policy.json': {
        thresholds: { overall: 90, critical: { security: 95 } },
        weights: { security: 3, quality: 2 },
        licenses: { allowed: ['MIT'] },
      },
    });

    const raw: AuditConfig = {
      extends: './org-policy.json',
      thresholds: { overall: 75 },
      weights: { quality: 5 },
    };

    const resolved = await resolveLayeredConfig(raw, '/project/.techauditrc.json', '/project');

    expect(resolved).toEqual({
      // repo override wins, inherited sibling key (critical) is kept via deep merge
      thresholds: { overall: 75, critical: { security: 95 } },
      // deep merge on the weights record: security inherited, quality overridden
      weights: { security: 3, quality: 5 },
      licenses: { allowed: ['MIT'] },
    });
    expect('extends' in resolved).toBe(false);
  });

  it('applies "extends" array entries in order (later wins), then the repo file', async () => {
    mountFiles({
      '/project/base.json': { thresholds: { overall: 50 }, concurrency: 2 },
      '/project/team.json': { thresholds: { overall: 80 } },
    });

    const raw: AuditConfig = {
      extends: ['./base.json', './team.json'],
      concurrency: 4,
    };

    const resolved = await resolveLayeredConfig(raw, '/project/.techauditrc.json', '/project');

    expect(resolved).toEqual({ thresholds: { overall: 80 }, concurrency: 4 });
  });

  it('resolves a bare specifier as an npm policy package', async () => {
    mountFiles({
      '/project/node_modules/@myorg/tech-audit-policy/.techauditrc.json': {
        profile: 'enterprise',
        gate: { minConfidence: 'high' },
      },
    });

    const raw: AuditConfig = { extends: '@myorg/tech-audit-policy' };

    const resolved = await resolveLayeredConfig(raw, '/project/.techauditrc.json', '/project');

    expect(resolved).toEqual({ profile: 'enterprise', gate: { minConfidence: 'high' } });
  });

  it('follows nested "extends" chains', async () => {
    mountFiles({
      '/project/a.json': { extends: './b.json', weights: { quality: 2 } },
      '/project/b.json': { weights: { security: 4 }, concurrency: 1 },
    });

    const raw: AuditConfig = { extends: './a.json' };

    const resolved = await resolveLayeredConfig(raw, '/project/.techauditrc.json', '/project');

    expect(resolved).toEqual({ weights: { security: 4, quality: 2 }, concurrency: 1 });
  });

  it('detects and ignores circular "extends" references', async () => {
    mountFiles({
      '/project/a.json': { extends: './b.json', concurrency: 3 },
      '/project/b.json': { extends: './a.json', concurrency: 9 },
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const raw: AuditConfig = { extends: './a.json' };
    const resolved = await resolveLayeredConfig(raw, '/project/.techauditrc.json', '/project');

    expect(resolved).toEqual({ concurrency: 3 });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Circular'));
  });

  it('warns and skips an unresolvable "extends" entry', async () => {
    mountFiles({});
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const raw: AuditConfig = { extends: './missing.json', concurrency: 2 };
    const resolved = await resolveLayeredConfig(raw, '/project/.techauditrc.json', '/project');

    expect(resolved).toEqual({ concurrency: 2 });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Could not resolve'));
  });

  it('warns and skips a non-string "extends" entry', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const raw = { extends: [42], concurrency: 2 } as unknown as AuditConfig;
    const resolved = await resolveLayeredConfig(raw, '/project/.techauditrc.json', '/project');

    expect(resolved).toEqual({ concurrency: 2 });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid "extends" entry'));
  });

  it('tries a ".json" suffix for an extensionless path entry', async () => {
    mountFiles({ '/project/shared/policy.json': { concurrency: 7 } });

    const raw: AuditConfig = { extends: './shared/policy' };
    const resolved = await resolveLayeredConfig(raw, '/project/.techauditrc.json', '/project');

    expect(resolved).toEqual({ concurrency: 7 });
  });
});
