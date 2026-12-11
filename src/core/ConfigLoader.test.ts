import fs from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { loadConfig } from './ConfigLoader';

vi.mock('node:fs/promises');

const mockFs = vi.mocked(fs);

describe('loadConfig', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns empty config when no config file exists', async () => {
    const error = new Error('ENOENT') as Error & { code: string };
    error.code = 'ENOENT';
    mockFs.access.mockRejectedValue(error);

    const config = await loadConfig('/project');
    expect(config).toEqual({});
  });

  it('loads a valid config with all options', async () => {
    const fullConfig = {
      aspects: {
        enabled: ['typescript', 'eslint'],
        disabled: ['todo-comments'],
      },
      ignore: ['**/generated/**', '**/vendor/**'],
      thresholds: {
        overall: 70,
        critical: { security: 80 },
      },
      licenses: { allowed: ['MIT'], highRisk: ['GPL-3.0'] },
      weights: { security: 2 },
      aspectWeights: { typescript: 1.5 },
      concurrency: 3,
      aspectTimeoutMs: 30_000,
    };

    mockFs.access.mockResolvedValue(undefined);
    mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(fullConfig)));

    const config = await loadConfig('/project');

    expect(config.aspects).toEqual({
      enabled: ['typescript', 'eslint'],
      disabled: ['todo-comments'],
    });
    expect(config.ignore).toEqual(['**/generated/**', '**/vendor/**']);
    expect(config.thresholds).toEqual({ overall: 70, critical: { security: 80 } });
    expect(config.licenses).toEqual({ allowed: ['MIT'], highRisk: ['GPL-3.0'] });
    expect(config.weights).toEqual({ security: 2 });
    expect(config.concurrency).toBe(3);
  });

  describe('aspects validation', () => {
    it('accepts valid aspects config with enabled array', async () => {
      const configData = { aspects: { enabled: ['typescript', 'eslint'] } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.aspects?.enabled).toEqual(['typescript', 'eslint']);
    });

    it('accepts valid aspects config with disabled array', async () => {
      const configData = { aspects: { disabled: ['todo-comments'] } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.aspects?.disabled).toEqual(['todo-comments']);
    });

    it('warns and strips invalid enabled value', async () => {
      const configData = { aspects: { enabled: 'not-an-array', disabled: ['todo-comments'] } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('aspects.enabled'));
      expect(config.aspects?.enabled).toBeUndefined();
      expect(config.aspects?.disabled).toEqual(['todo-comments']);
    });

    it('returns undefined aspects when both enabled and disabled are invalid', async () => {
      const configData = { aspects: { enabled: 123, disabled: true } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.aspects).toBeUndefined();
    });

    it('warns and strips aspects when value is null', async () => {
      const configData = { aspects: null };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('aspects'));
      expect(config.aspects).toBeUndefined();
    });

    it('warns and strips aspects when value is a primitive', async () => {
      const configData = { aspects: 'not-an-object' };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('aspects'));
      expect(config.aspects).toBeUndefined();
    });

    it('warns and strips aspects when value is an array', async () => {
      const configData = { aspects: ['typescript', 'eslint'] };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('aspects'));
      expect(config.aspects).toBeUndefined();
    });
  });

  describe('ignore validation', () => {
    it('accepts valid ignore patterns', async () => {
      const configData = { ignore: ['**/generated/**', '**/vendor/**'] };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.ignore).toEqual(['**/generated/**', '**/vendor/**']);
    });

    it('warns and strips invalid ignore value', async () => {
      const configData = { ignore: 'not-an-array' };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('ignore'));
      expect(config.ignore).toBeUndefined();
    });

    it('warns when ignore contains non-string values', async () => {
      const configData = { ignore: [123, true] };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('ignore'));
      expect(config.ignore).toBeUndefined();
    });
  });

  describe('thresholds validation', () => {
    it('accepts valid thresholds config', async () => {
      const configData = { thresholds: { overall: 70, critical: { security: 80 } } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.thresholds?.overall).toBe(70);
      expect(config.thresholds?.critical).toEqual({ security: 80 });
    });

    it('warns and strips overall threshold outside 0-100 range', async () => {
      const configData = { thresholds: { overall: 150 } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('thresholds.overall'));
      expect(config.thresholds).toBeUndefined();
    });

    it('warns and strips negative overall threshold', async () => {
      const configData = { thresholds: { overall: -10 } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('thresholds.overall'));
      expect(config.thresholds).toBeUndefined();
    });

    it('warns and strips unknown categories in critical thresholds', async () => {
      const configData = { thresholds: { critical: { 'unknown-category': 80 } } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Unknown category'));
      expect(config.thresholds).toBeUndefined();
    });

    it('warns and strips invalid critical threshold values', async () => {
      const configData = { thresholds: { critical: { security: 200 } } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid threshold'));
      expect(config.thresholds).toBeUndefined();
    });

    it('keeps valid critical entries while stripping invalid ones', async () => {
      const configData = {
        thresholds: {
          overall: 70,
          critical: { security: 80, 'invalid-cat': 50 },
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.thresholds?.overall).toBe(70);
      expect(config.thresholds?.critical).toEqual({ security: 80 });
    });

    it('warns and strips thresholds when value is null', async () => {
      const configData = { thresholds: null };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('thresholds'));
      expect(config.thresholds).toBeUndefined();
    });

    it('warns and strips thresholds when value is a primitive', async () => {
      const configData = { thresholds: 'not-an-object' };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('thresholds'));
      expect(config.thresholds).toBeUndefined();
    });

    it('warns and strips critical when value is null', async () => {
      const configData = { thresholds: { overall: 70, critical: null } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('thresholds.critical'));
      expect(config.thresholds?.overall).toBe(70);
      expect(config.thresholds?.critical).toBeUndefined();
    });
  });

  describe('profile and security cap preservation', () => {
    it('preserves profile when other fields are sanitized', async () => {
      const configData = {
        profile: 'production',
        ignore: 'not-an-array',
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.profile).toBe('production');
    });

    it('keeps config sections the profile merge does not enumerate', async () => {
      const configData = {
        profile: 'production',
        remediation: { maxFixes: 3 },
        gate: { minConfidence: 'high' },
        cache: { enabled: false },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.profile).toBe('production');
      expect(config.remediation).toEqual({ maxFixes: 3 });
      expect(config.gate).toEqual({ minConfidence: 'high' });
      expect(config.cache).toEqual({ enabled: false });
      // The profile's own defaults still apply to the fields it does define.
      expect(config.thresholds?.overall).toBe(65);
    });

    it('preserves securityScoreCap when other fields are sanitized', async () => {
      const configData = {
        securityScoreCap: 72,
        thresholds: {
          overall: 200,
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.securityScoreCap).toBe(72);
    });
  });

  describe('dependencyFreshness validation', () => {
    it('loads a valid dependencyFreshness config', async () => {
      const configData = {
        dependencyFreshness: { targetLibyears: 5, maxLibyears: 30, scope: 'production' },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.dependencyFreshness).toEqual({
        targetLibyears: 5,
        maxLibyears: 30,
        scope: 'production',
      });
    });

    it('drops invalid fields and a threshold pair whose maximum does not exceed the target', async () => {
      const configData = {
        dependencyFreshness: { targetLibyears: 20, maxLibyears: 10, scope: 'dev' },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.dependencyFreshness).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('maxLibyears'));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('dependencyFreshness.scope'));
      warnSpy.mockRestore();
    });

    it('compares a single threshold with the default of the omitted one', async () => {
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(
        Buffer.from(JSON.stringify({ dependencyFreshness: { maxLibyears: 5, scope: 'all' } })),
      );

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.dependencyFreshness).toEqual({ scope: 'all' });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('(5)'));
      warnSpy.mockRestore();
    });

    it('warns and strips dependencyFreshness when it is not an object', async () => {
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify({ dependencyFreshness: 5 })));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.dependencyFreshness).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('dependencyFreshness'));
      warnSpy.mockRestore();
    });
  });

  describe('prSize validation', () => {
    it('loads a valid prSize config', async () => {
      const configData = {
        prSize: {
          scale: 800,
          deletionWeight: 0.5,
          fileSpreadFactor: 5,
          fileTypeWeights: { source: 1.2, test: 0.1, generated: 0 },
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.prSize).toEqual({
        scale: 800,
        deletionWeight: 0.5,
        fileSpreadFactor: 5,
        fileTypeWeights: { source: 1.2, test: 0.1, generated: 0 },
      });
    });

    it('warns and strips prSize when it is not an object', async () => {
      const configData = { prSize: 'large' };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('prSize'));
      expect(config.prSize).toBeUndefined();
    });

    it('drops invalid scale but keeps valid file type weights', async () => {
      const configData = {
        prSize: {
          scale: -10,
          fileTypeWeights: { source: 1, test: -1 },
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.prSize?.scale).toBeUndefined();
      expect(config.prSize?.fileTypeWeights).toEqual({ source: 1 });
    });
  });

  describe('gate validation', () => {
    it('accepts a valid gate.minConfidence value', async () => {
      const configData = { gate: { minConfidence: 'high' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.gate?.minConfidence).toBe('high');
    });

    it('drops an invalid gate.minConfidence value with a warning', async () => {
      const configData = { gate: { minConfidence: 'super-high' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('gate.minConfidence'));
      expect(config.gate?.minConfidence).toBeUndefined();
    });

    it('keeps gate.onAspectFailure next to a budget and a minimum confidence', async () => {
      const configData = {
        gate: {
          onAspectFailure: 'ignore',
          minConfidence: 'high',
          budget: { overall: 20, categories: { security: 5, unknown: 3 } },
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.gate).toEqual({
        onAspectFailure: 'ignore',
        minConfidence: 'high',
        budget: { overall: 20, categories: { security: 5 } },
      });
    });

    it('keeps gate.onAspectFailure when gate.minConfidence is invalid', async () => {
      const configData = { gate: { onAspectFailure: 'fail', minConfidence: 'super-high' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.gate).toEqual({ onAspectFailure: 'fail' });
    });

    it('drops an invalid gate.onAspectFailure value with a warning', async () => {
      const configData = { gate: { onAspectFailure: 'explode', minConfidence: 'high' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('gate.onAspectFailure'));
      expect(config.gate).toEqual({ minConfidence: 'high' });
    });

    it('ignores a non-object gate value with a warning', async () => {
      const configData = { gate: 'high' };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"gate"'));
      expect(config.gate).toBeUndefined();
    });

    it('accepts a valid gate.budget with overall and per-category values', async () => {
      const configData = {
        gate: { budget: { overall: 20, categories: { security: 5, quality: 10 } } },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.gate?.budget).toEqual({
        overall: 20,
        categories: { security: 5, quality: 10 },
      });
    });

    it('drops an invalid gate.budget.overall value with a warning', async () => {
      const configData = { gate: { budget: { overall: -5 } } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('gate.budget.overall'));
      expect(config.gate?.budget?.overall).toBeUndefined();
    });

    it('drops unknown categories in gate.budget.categories with a warning', async () => {
      const configData = { gate: { budget: { categories: { bogus: 5, security: 3 } } } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('gate.budget.categories'));
      expect(config.gate?.budget?.categories).toEqual({ security: 3 });
    });

    it('ignores a non-object gate.budget value with a warning', async () => {
      const configData = { gate: { budget: 'lots' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"gate.budget"'));
      expect(config.gate?.budget).toBeUndefined();
    });

    it('keeps minConfidence when budget is invalid', async () => {
      const configData = { gate: { minConfidence: 'high', budget: { overall: -1 } } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.gate?.minConfidence).toBe('high');
      expect(config.gate?.budget).toBeUndefined();
    });

    it('keeps a valid budget when minConfidence is invalid', async () => {
      const configData = { gate: { minConfidence: 'super-high', budget: { overall: 20 } } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.gate?.minConfidence).toBeUndefined();
      expect(config.gate?.budget).toEqual({ overall: 20 });
    });
  });

  describe('plugins validation', () => {
    it('accepts an array of plugin specifiers', async () => {
      const configData = { plugins: ['./audit-plugin', 'tech-audit-plugin-acme'] };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.plugins).toEqual(['./audit-plugin', 'tech-audit-plugin-acme']);
    });

    it('keeps plugins when another key is sanitized', async () => {
      const configData = { plugins: ['./audit-plugin'], concurrency: -1 };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.plugins).toEqual(['./audit-plugin']);
      expect(config.concurrency).toBeUndefined();
    });

    it('drops a non-array plugins value with a warning', async () => {
      const configData = { plugins: './audit-plugin' };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"plugins"'));
      expect(config.plugins).toBeUndefined();
    });
  });

  describe('customRules validation', () => {
    it('keeps valid custom rules and drops invalid ones with a warning', async () => {
      const configData = {
        profile: 'production',
        customRules: [
          { id: 'readme', type: 'requiredFile', message: 'README required', path: 'README.md' },
          { id: 'broken', type: 'maxFileLines', message: 'Too long' },
        ],
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.customRules).toEqual([
        { id: 'readme', type: 'requiredFile', message: 'README required', path: 'README.md' },
      ]);
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"customRules[1]"'));
    });
  });

  describe('falsePositives validation', () => {
    it('accepts a valid falsePositives.path value', async () => {
      const configData = { falsePositives: { path: '.techauditrc.falsepositives.json' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.falsePositives?.path).toBe('.techauditrc.falsepositives.json');
    });

    it('drops an invalid falsePositives.path value with a warning', async () => {
      const configData = { falsePositives: { path: 123 } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('falsePositives.path'));
      expect(config.falsePositives).toBeUndefined();
    });

    it('ignores a non-object falsePositives value with a warning', async () => {
      const configData = { falsePositives: 'yes' };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"falsePositives"'));
      expect(config.falsePositives).toBeUndefined();
    });

    it('treats a blank falsePositives.path as unset', async () => {
      const configData = { falsePositives: { path: ' '.repeat(3) } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('falsePositives.path'));
      expect(config.falsePositives).toEqual({});
    });
  });

  describe('largeRepository validation', () => {
    it('accepts valid limits', async () => {
      const largeRepository = { fileThreshold: 10_000, sampleSize: 2000, maxMemoryMb: 4096 };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify({ largeRepository })));

      const config = await loadConfig('/project');
      expect(config.largeRepository).toEqual(largeRepository);
    });

    it('drops invalid limits with a warning and keeps the valid ones', async () => {
      const configData = {
        largeRepository: { fileThreshold: -5, sampleSize: 'many', maxMemoryMb: 1024 },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('largeRepository.fileThreshold'),
      );
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('largeRepository.sampleSize'));
      expect(config.largeRepository).toEqual({ maxMemoryMb: 1024 });
    });

    it('ignores a largeRepository value that is not an object', async () => {
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify({ largeRepository: 5 })));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"largeRepository"'));
      expect(config.largeRepository).toBeUndefined();
    });
  });

  describe('cache validation', () => {
    it('accepts a valid cache config', async () => {
      const configData = { cache: { enabled: false, path: '.cache/techaudit.json' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');
      expect(config.cache).toEqual({ enabled: false, path: '.cache/techaudit.json' });
    });

    it('drops an invalid cache.enabled value with a warning', async () => {
      const configData = { cache: { enabled: 'yes' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('cache.enabled'));
      expect(config.cache).toBeUndefined();
    });

    it('drops an invalid cache.path value with a warning', async () => {
      const configData = { cache: { path: 123 } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('cache.path'));
      expect(config.cache).toBeUndefined();
    });

    it('ignores a non-object cache value with a warning', async () => {
      const configData = { cache: 'yes' };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"cache"'));
      expect(config.cache).toBeUndefined();
    });

    it('rejects an array cache value with a warning', async () => {
      const configData = { cache: [] };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"cache"'));
      expect(config.cache).toBeUndefined();
    });

    it('treats a blank cache.path as unset', async () => {
      const configData = { cache: { path: ' '.repeat(3) } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('cache.path'));
      expect(config.cache).toEqual({});
    });
  });

  describe('sbom validation', () => {
    it('accepts a valid sbom config', async () => {
      const configData = { sbom: { enabled: true, path: 'reports/sbom.json' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.sbom).toEqual({ enabled: true, path: 'reports/sbom.json' });
    });

    it('drops invalid sbom fields and warns', async () => {
      const configData = { sbom: { enabled: 'yes', path: '  ' } };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('sbom.enabled'));
      expect(config.sbom).toBeUndefined();
    });
  });

  describe('bundleBudget validation', () => {
    it('accepts a valid bundleBudget config', async () => {
      const configData = {
        bundleBudget: {
          outputDirectories: ['dist'],
          budgets: [{ name: 'main', pattern: '**/index-*.js', maxKb: 250 }],
          totalMaxKb: 500,
          baselinePath: '.bundle-baseline.json',
          maxRegressionPercent: 5,
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.bundleBudget).toEqual(configData.bundleBudget);
    });

    it('drops budget entries without a pattern and warns', async () => {
      const configData = {
        bundleBudget: {
          budgets: [{ maxKb: 100 }, { pattern: '**/*.css', maxKb: 50 }],
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('pattern'));
      expect(config.bundleBudget?.budgets).toEqual([{ pattern: '**/*.css', maxKb: 50 }]);
    });

    it('ignores a non-object bundleBudget and warns', async () => {
      const configData = { bundleBudget: 'dist' };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('bundleBudget'));
      expect(config.bundleBudget).toBeUndefined();
    });

    it('accepts a zero maxRegressionPercent but rejects a negative one', async () => {
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(
        Buffer.from(JSON.stringify({ bundleBudget: { maxRegressionPercent: 0 } })),
      );
      const zeroConfig = await loadConfig('/project');
      expect(zeroConfig.bundleBudget).toEqual({ maxRegressionPercent: 0 });

      mockFs.readFile.mockResolvedValue(
        Buffer.from(JSON.stringify({ bundleBudget: { maxRegressionPercent: -1 } })),
      );
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const negativeConfig = await loadConfig('/project');
      expect(negativeConfig.bundleBudget).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('maxRegressionPercent'));
    });
  });

  describe('ai.consensus validation', () => {
    it('accepts a provider, a model and severities', async () => {
      const configData = {
        ai: { consensus: { provider: 'openai', model: 'gpt-5', severities: ['critical', 'high'] } },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.ai).toEqual(configData.ai);
    });

    it('keeps an empty consensus object, which enables consensus with the defaults', async () => {
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify({ ai: { consensus: {} } })));

      const config = await loadConfig('/project');

      expect(config.ai).toEqual({ consensus: {} });
    });

    it('drops invalid fields with a warning', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const configData = {
        ai: { consensus: { provider: '', model: 'gpt-5', severities: ['fatal'] } },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.ai).toEqual({ consensus: { model: 'gpt-5' } });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('ai.consensus.provider'));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('ai.consensus.severities'));
    });

    it('ignores a non-object ai section', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify({ ai: 'yes' })));

      const config = await loadConfig('/project');

      expect(config.ai).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"ai"'));
    });
  });

  describe('aiCost validation', () => {
    it('accepts a budget and model prices', async () => {
      const configData = {
        aiCost: {
          budgetUsd: 2.5,
          pricing: {
            'gpt-4o': {
              inputPerMillionUsd: 2.5,
              outputPerMillionUsd: 10,
              cacheReadPerMillionUsd: 1.25,
            },
          },
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.aiCost).toEqual(configData.aiCost);
    });

    it('drops an invalid budget and incomplete prices, keeping the valid ones', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const configData = {
        aiCost: {
          budgetUsd: 0,
          pricing: {
            'gpt-4o': { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 },
            broken: { inputPerMillionUsd: 1 },
            negative: { inputPerMillionUsd: -1, outputPerMillionUsd: 1 },
            notAnObject: 3,
          },
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.aiCost).toEqual({
        pricing: { 'gpt-4o': { inputPerMillionUsd: 2.5, outputPerMillionUsd: 10 } },
      });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('aiCost.budgetUsd'));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('aiCost.pricing.broken'));
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('aiCost.pricing.notAnObject'));
    });

    it('accepts shouldShareProjectContext and ignores a non-boolean value', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValueOnce(
        Buffer.from(JSON.stringify({ aiCost: { shouldShareProjectContext: false } })),
      );

      const disabled = await loadConfig('/project');
      expect(disabled.aiCost).toEqual({ shouldShareProjectContext: false });

      mockFs.readFile.mockResolvedValueOnce(
        Buffer.from(JSON.stringify({ aiCost: { budgetUsd: 1, shouldShareProjectContext: 'no' } })),
      );

      const invalid = await loadConfig('/project');
      expect(invalid.aiCost).toEqual({ budgetUsd: 1 });
      expect(warnSpy).toHaveBeenCalledWith(
        expect.stringContaining('aiCost.shouldShareProjectContext'),
      );
    });

    it('ignores an aiCost value that is not an object', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify({ aiCost: [1] })));

      const config = await loadConfig('/project');

      expect(config.aiCost).toBeUndefined();
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('"aiCost"'));
    });
  });

  describe('techDebt validation', () => {
    it('accepts a valid techDebt config', async () => {
      const configData = {
        techDebt: {
          hourlyRate: 120,
          currency: 'USD',
          hoursBySeverity: { critical: 12, low: 0.25 },
        },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const config = await loadConfig('/project');

      expect(config.techDebt).toEqual(configData.techDebt);
    });

    it('drops an invalid hourlyRate and unknown severity keys, keeping the rest', async () => {
      const configData = {
        techDebt: { hourlyRate: -5, hoursBySeverity: { critical: 10, bogus: 3 } },
      };
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify(configData)));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('techDebt.hourlyRate'));
      expect(config.techDebt).toEqual({ hoursBySeverity: { critical: 10 } });
    });

    it('ignores a non-object techDebt value and warns', async () => {
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify({ techDebt: 85 })));

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('techDebt'));
      expect(config.techDebt).toBeUndefined();
    });
  });

  describe('layered policy ("extends")', () => {
    it('inherits an org policy and lets the repo file override it', async () => {
      const files: Readonly<Record<string, unknown>> = {
        '/project/.techauditrc.json': {
          extends: './org-policy.json',
          thresholds: { overall: 70 },
        },
        '/project/org-policy.json': {
          thresholds: { overall: 90 },
          weights: { security: 3 },
          concurrency: 2,
        },
      };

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
          throw new Error(`unexpected read: ${target as string}`);
        }
        return Buffer.from(JSON.stringify(content));
      });

      const config = await loadConfig('/project');

      expect(config.thresholds).toEqual({ overall: 70 });
      expect(config.weights).toEqual({ security: 3 });
      expect(config.concurrency).toBe(2);
      expect('extends' in config).toBe(false);
    });
  });

  describe('overrides', () => {
    const enoent = (): Error => Object.assign(new Error('ENOENT'), { code: 'ENOENT' });

    it('expands the defaults of an overridden profile', async () => {
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify({ profile: 'prototype' })));

      const config = await loadConfig('/project', { profile: 'production' });

      expect(config.profile).toBe('production');
      expect(config.thresholds?.overall).toBe(65);
    });

    it('applies a profile override when no config file exists', async () => {
      mockFs.access.mockRejectedValue(enoent());

      const config = await loadConfig('/project', { profile: 'enterprise' });

      expect(config.thresholds?.overall).toBe(75);
    });

    it('resolves an extends override', async () => {
      mockFs.access.mockImplementation(async (target) => {
        if (target === '/project/org-policy.json') {
          return undefined;
        }
        throw enoent();
      });
      mockFs.readFile.mockResolvedValue(Buffer.from(JSON.stringify({ concurrency: 2 })));

      const config = await loadConfig('/project', { extends: './org-policy.json' });

      expect(config.concurrency).toBe(2);
      expect('extends' in config).toBe(false);
    });
  });

  describe('remediation config', () => {
    it('keeps a valid remediation section', async () => {
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(
        Buffer.from(
          JSON.stringify({
            concurrency: 2,
            remediation: {
              minSeverity: 'high',
              minConfidence: 'high',
              maxFixes: 5,
              maxFiles: 3,
              maxChangedLinesPerFix: 25,
              excludePaths: ['src/generated/**'],
              verifyCommands: ['npm run lint', 'npm test'],
              isVerificationEnabled: true,
            },
          }),
        ),
      );

      const config = await loadConfig('/project');

      expect(config.remediation).toEqual({
        minSeverity: 'high',
        minConfidence: 'high',
        maxFixes: 5,
        maxFiles: 3,
        maxChangedLinesPerFix: 25,
        excludePaths: ['src/generated/**'],
        verifyCommands: ['npm run lint', 'npm test'],
        isVerificationEnabled: true,
      });
    });

    it('drops invalid remediation fields and warns', async () => {
      mockFs.access.mockResolvedValue(undefined);
      mockFs.readFile.mockResolvedValue(
        Buffer.from(
          JSON.stringify({
            remediation: {
              minSeverity: 'urgent',
              minConfidence: 'certain',
              maxFixes: 0,
              excludePaths: 'src/**',
              verifyCommands: ['npm test'],
            },
          }),
        ),
      );

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const config = await loadConfig('/project');

      expect(config.remediation).toEqual({ verifyCommands: ['npm test'] });
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('remediation.minSeverity'));
    });
  });

  it('warns on invalid JSON in config file', async () => {
    mockFs.access.mockResolvedValue(undefined);
    mockFs.readFile.mockResolvedValue(Buffer.from('{ invalid json }'));

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const config = await loadConfig('/project');

    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to parse'),
      expect.anything(),
    );
    expect(config).toEqual({});
  });
});
