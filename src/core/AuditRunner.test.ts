import { afterEach, describe, expect, it, vi } from 'vitest';

import { type AspectId, type AuditAspect, type AuditContext, type AspectResult } from '../types';
import { AuditRunner, defaultCategoryWeights } from './AuditRunner';

function makeAspectId(value: string): AspectId {
  return value as AspectId;
}

function makeAspectResult(id: string, score: number): AspectResult {
  return {
    aspectId: makeAspectId(id),
    aspectName: id,
    score,
    summary: 'Test summary',
    details: 'Test details',
    issues: [],
  };
}

function makeAspect(id: string, score: number): AuditAspect {
  return {
    id: makeAspectId(id),
    name: id,
    run: vi.fn().mockResolvedValue(makeAspectResult(id, score)),
  };
}

function makeContext(config: AuditContext['config'] = {}): AuditContext {
  return {
    projectRoot: '/test',
    files: [],
    config,
    isPrMode: false,
    getChangedFiles: vi.fn().mockResolvedValue([]),
    getDiff: vi.fn().mockResolvedValue(''),
    readFile: vi.fn().mockRejectedValue(new Error('not found')),
    fileExists: vi.fn().mockResolvedValue(false),
    execCommand: vi.fn().mockResolvedValue(''),
    execCommandWithArgs: vi.fn().mockResolvedValue(''),
  };
}

describe('defaultCategoryWeights', () => {
  it('has security weight of 2', () => {
    expect(defaultCategoryWeights.security).toBe(2);
  });

  it('has weight of 1 for all non-security categories', () => {
    expect(defaultCategoryWeights.architecture).toBe(1);
    expect(defaultCategoryWeights.eslint).toBe(1);
    expect(defaultCategoryWeights.process).toBe(1);
    expect(defaultCategoryWeights.quality).toBe(1);
    expect(defaultCategoryWeights.typescript).toBe(1);
  });
});

describe('AuditRunner', () => {
  describe('run with no aspects', () => {
    it('returns overall score of 0 when no aspects are registered', async () => {
      const runner = new AuditRunner();
      const result = await runner.run(makeContext());
      expect(result.overallScore).toBe(0);
    });
  });

  describe('run with equal-weight aspects', () => {
    it('computes simple average when all aspects have equal weight', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-1', 80), 'quality');
      runner.registerAspect(makeAspect('quality-2', 60), 'quality');

      const result = await runner.run(makeContext());
      // (80 + 60) / 2 = 70
      expect(result.overallScore).toBe(70);
    });

    it('uses weight of 1 for aspects without a registered category', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('unknown-1', 80));
      runner.registerAspect(makeAspect('unknown-2', 60));

      const result = await runner.run(makeContext());
      // (80*1 + 60*1) / (1+1) = 70
      expect(result.overallScore).toBe(70);
    });
  });

  describe('run with default category weights', () => {
    it('weighted score differs from simple average when security aspect has low score', async () => {
      const runner = new AuditRunner();
      // security weight = 2 by default, quality weight = 1
      runner.registerAspect(makeAspect('secrets', 20), 'security');
      runner.registerAspect(makeAspect('prettier', 100), 'quality');

      const result = await runner.run(makeContext());
      // weighted: (20*2 + 100*1) / (2+1) = 140/3 ≈ 47
      // simple: (20 + 100) / 2 = 60
      expect(result.overallScore).toBe(47);
      expect(result.overallScore).not.toBe(60);
    });

    it('applies default security weight of 2 without any config', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('npm-audit', 50), 'security');
      runner.registerAspect(makeAspect('complexity', 100), 'quality');

      const result = await runner.run(makeContext());
      // (50*2 + 100*1) / (2+1) = 200/3 ≈ 67
      expect(result.overallScore).toBe(67);
    });
  });

  describe('run with custom config weights', () => {
    it('uses config category weights over defaults', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('secrets', 20), 'security');
      runner.registerAspect(makeAspect('prettier', 100), 'quality');

      const context = makeContext({ weights: { security: 3, quality: 1 } });
      const result = await runner.run(context);
      // (20*3 + 100*1) / (3+1) = 160/4 = 40
      expect(result.overallScore).toBe(40);
    });

    it('falls back to default weight for categories not in config', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('secrets', 20), 'security');
      runner.registerAspect(makeAspect('complexity', 100), 'quality');

      // Only override security, quality falls back to default (1)
      const context = makeContext({ weights: { security: 4 } });
      const result = await runner.run(context);
      // (20*4 + 100*1) / (4+1) = 180/5 = 36
      expect(result.overallScore).toBe(36);
    });
  });

  describe('run with per-aspect weight overrides', () => {
    it('per-aspect weight takes priority over category weight', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('secrets', 20), 'security');
      runner.registerAspect(makeAspect('prettier', 100), 'quality');

      // Override secrets aspect weight to 1 (even though security category default is 2)
      const context = makeContext({ aspectWeights: { secrets: 1 } });
      const result = await runner.run(context);
      // (20*1 + 100*1) / (1+1) = 60
      expect(result.overallScore).toBe(60);
    });

    it('per-aspect weight takes priority over config category weight', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('secrets', 20), 'security');
      runner.registerAspect(makeAspect('prettier', 100), 'quality');

      const context = makeContext({
        weights: { security: 3 },
        aspectWeights: { secrets: 1 },
      });
      const result = await runner.run(context);
      // secrets gets aspect weight 1, prettier gets quality default weight 1
      // (20*1 + 100*1) / (1+1) = 60
      expect(result.overallScore).toBe(60);
    });
  });

  describe('run error handling', () => {
    it('assigns score 0 when an aspect throws an error', async () => {
      const runner = new AuditRunner();
      const failingAspect: AuditAspect = {
        id: makeAspectId('failing-aspect'),
        name: 'Failing Aspect',
        run: vi.fn().mockRejectedValue(new Error('Aspect failed')),
      };
      runner.registerAspect(failingAspect, 'quality');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await runner.run(makeContext());

      expect(result.overallScore).toBe(0);
      expect(result.aspects[0]?.score).toBe(0);
      expect(result.aspects[0]?.summary).toBe('Error executing aspect');
    });

    it('uses weighted score of 0 for error aspects in overall calculation', async () => {
      const runner = new AuditRunner();
      const failingAspect: AuditAspect = {
        id: makeAspectId('failing-security'),
        name: 'Failing Security',
        run: vi.fn().mockRejectedValue(new Error('failed')),
      };
      runner.registerAspect(failingAspect, 'security');
      runner.registerAspect(makeAspect('prettier', 100), 'quality');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await runner.run(makeContext());

      // (0*2 + 100*1) / (2+1) = 100/3 ≈ 33
      expect(result.overallScore).toBe(33);
    });
  });

  describe('run result metadata', () => {
    it('reads project name from package.json when available', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-check', 80), 'quality');

      const context = makeContext();
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue(
        JSON.stringify({ name: 'my-test-project' }),
      );

      const result = await runner.run(context);
      expect(result.projectName).toBe('my-test-project');
    });

    it('uses "Unknown Project" when package.json is not available', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-check', 80), 'quality');

      const result = await runner.run(makeContext());
      expect(result.projectName).toBe('Unknown Project');
    });

    it('sets isPrMode from context', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-check', 80), 'quality');

      const context = makeContext();
      const result = await runner.run(context);
      expect(result.isPrMode).toBe(false);
    });
  });

  afterEach((): void => {
    vi.restoreAllMocks();
  });
});
