import fastGlob from 'fast-glob';
import { availableParallelism } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AspectSkippedError } from './AspectSkippedError';
import { type AspectId, type AuditAspect, type AuditContext, type AspectResult } from '../types';
import { FileSystemAuditContext } from './AuditContext';
import {
  AuditRunner,
  defaultAspectConcurrency,
  defaultCategoryWeights,
  mergeSkippedAspects,
} from './AuditRunner';
import { createHistoryEntry } from './ScoreHistory';
import { getAvailableAspects } from '../config/aspects';
import { type AiPromptVersion, aiPromptVersions } from '../prompts/promptVersions';
import { type AiGenerationOptions, type AiService } from '../services/AiService';
import { parseSourceFile } from '../utils/astParser';
import { ResultCache } from '../utils/resultCache';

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

function makeAspectWithCriticalIssue(id: string, score: number): AuditAspect {
  return {
    id: makeAspectId(id),
    name: id,
    run: vi.fn().mockResolvedValue({
      ...makeAspectResult(id, score),
      issues: [{ severity: 'critical', message: 'Critical issue' }],
    }),
  };
}

function makeAiAspect(id: string, score: number): AuditAspect {
  return {
    id: makeAspectId(id),
    name: id,
    aiMode: 'required' as const,
    run: vi.fn().mockResolvedValue(makeAspectResult(id, score)),
  };
}

function makeHangingAspect(
  id: string,
  options?: { readonly aiMode?: 'required' | 'optional' },
): AuditAspect {
  const base = {
    id: makeAspectId(id),
    name: id,
    run: vi.fn().mockImplementation(
      () =>
        new Promise<AspectResult>(() => {
          // intentionally never resolves
        }),
    ),
  };
  if (options?.aiMode !== undefined) {
    return { ...base, aiMode: options.aiMode };
  }
  return base;
}

function makeContext(
  config: AuditContext['config'] = {},
  files: ReadonlyArray<string> = [],
): AuditContext {
  return {
    projectRoot: '/test',
    files,
    config,
    isPullRequestMode: false,
    getChangedFiles: vi.fn().mockResolvedValue([]),
    getDiff: vi.fn().mockResolvedValue(''),
    getPullRequestCommits: vi.fn().mockResolvedValue([]),
    readFile: vi.fn().mockRejectedValue(new Error('not found')),
    fileExists: vi.fn().mockResolvedValue(false),
    getFileSize: vi.fn().mockRejectedValue(new Error('not found')),
    execCommand: vi.fn().mockResolvedValue(''),
    execCommandWithArgs: vi.fn().mockResolvedValue(''),
    runCommand: vi.fn().mockResolvedValue({ stdout: '', stderr: '', exitCode: 0 }),
    getProjectGraph: vi.fn().mockResolvedValue({ modules: new Map(), circularDependencies: [] }),
  };
}

/** An AI service whose calls succeed; enough to make an aspect count as using AI. */
function makeIdleAiService(): AiService {
  return {
    generate: vi.fn().mockResolvedValue('{}'),
    generateWithUsage: vi.fn().mockResolvedValue({ text: '{}' }),
    setModel: vi.fn(),
    setEffort: vi.fn(),
    getAvailableModels: vi.fn().mockResolvedValue([]),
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

  describe('security score cap', () => {
    it('does not cap score when securityScoreCap is not configured', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspectWithCriticalIssue('security-check', 40), 'security');
      runner.registerAspect(makeAspect('quality-check', 100), 'quality');

      const result = await runner.run(makeContext());
      expect(result.overallScore).toBe(60);
    });

    it('caps score when securityScoreCap is configured and security has critical issues', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspectWithCriticalIssue('security-check', 40), 'security');
      runner.registerAspect(makeAspect('quality-check', 100), 'quality');

      const result = await runner.run(makeContext({ securityScoreCap: 50 }));
      expect(result.overallScore).toBe(50);
    });

    describe('with AI consensus', () => {
      function makeVerifier(verdict: 'confirmed' | 'disputed'): AiService {
        const text = JSON.stringify({ verdict, reason: `The second model ${verdict} it.` });
        return {
          generate: vi.fn().mockResolvedValue(text),
          generateWithUsage: vi.fn().mockResolvedValue({ text }),
          describeConfiguration: () => 'openai:gpt-5:medium',
          setModel: vi.fn(),
          setEffort: vi.fn(),
          getAvailableModels: vi.fn().mockResolvedValue([]),
        };
      }

      function makeRunner(criticalAspectId: string): AuditRunner {
        const runner = new AuditRunner();
        runner.registerAspect(
          {
            id: makeAspectId(criticalAspectId),
            name: criticalAspectId,
            run: vi.fn().mockResolvedValue({
              ...makeAspectResult(criticalAspectId, 40),
              issues: [
                { severity: 'critical', message: 'Critical issue', filePath: 'src/a.ts', line: 1 },
              ],
            }),
          },
          'security',
        );
        runner.registerAspect(makeAspect('quality-check', 100), 'quality');
        return runner;
      }

      function makeContextWithSource(): AuditContext {
        return {
          ...makeContext({ securityScoreCap: 50 }),
          readFile: vi.fn().mockResolvedValue('eval(userInput);\n'),
        };
      }

      it('does not cap the score on a critical AI finding the second model disputed', async () => {
        const result = await makeRunner('documentation').run(makeContextWithSource(), {
          consensus: { verifier: makeVerifier('disputed') },
        });

        expect(result.overallScore).toBe(60);
        expect(result.aspects[0]?.issues[0]).toMatchObject({
          severity: 'critical',
          confidence: 'low',
          consensus: { status: 'disputed', verifier: 'openai:gpt-5:medium' },
        });
        expect(result.aiConsensus).toEqual({ confirmed: 0, disputed: 1, unverified: 0 });
      });

      it('still caps the score on a confirmed critical AI finding', async () => {
        const result = await makeRunner('documentation').run(makeContextWithSource(), {
          consensus: { verifier: makeVerifier('confirmed') },
        });

        expect(result.overallScore).toBe(50);
        expect(result.aspects[0]?.issues[0]?.consensus?.status).toBe('confirmed');
      });

      it('leaves findings of aspects without AI prompts alone', async () => {
        const verifier = makeVerifier('disputed');

        const result = await makeRunner('security-check').run(makeContextWithSource(), {
          consensus: { verifier },
        });

        expect(verifier.generateWithUsage).not.toHaveBeenCalled();
        expect(result.overallScore).toBe(50);
        expect(result.aiConsensus).toBeUndefined();
      });
    });

    it('ignores invalid configured securityScoreCap values', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspectWithCriticalIssue('security-check', 40), 'security');
      runner.registerAspect(makeAspect('quality-check', 100), 'quality');

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const result = await runner.run(makeContext({ securityScoreCap: -1 }));

      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('Invalid securityScoreCap'));
      expect(result.overallScore).toBe(60);
    });
  });

  describe('run error handling', () => {
    it('reports an aspect that throws as failed instead of as a result with score 0', async () => {
      const runner = new AuditRunner();
      const failingAspect: AuditAspect = {
        id: makeAspectId('failing-aspect'),
        name: 'Failing Aspect',
        run: vi.fn().mockRejectedValue(new Error('Aspect failed\n    at stack frame')),
      };
      runner.registerAspect(failingAspect, 'quality');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await runner.run(makeContext());

      expect(result.aspects).toHaveLength(0);
      expect(result.failedAspects).toEqual([
        {
          aspectId: 'failing-aspect',
          aspectName: 'Failing Aspect',
          reason: 'Aspect failed',
          isTimeout: false,
        },
      ]);
    });

    it('leaves a failed aspect out of the overall score', async () => {
      const runner = new AuditRunner();
      const failingAspect: AuditAspect = {
        id: makeAspectId('failing-security'),
        name: 'Failing Security',
        run: vi.fn().mockRejectedValue(new Error('failed')),
      };
      runner.registerAspect(failingAspect, 'security');
      runner.registerAspect(makeAspect('prettier', 80), 'quality');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await runner.run(makeContext());

      expect(result.overallScore).toBe(80);
    });

    it('does not let a failed security aspect trigger the security score cap', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(
        {
          id: makeAspectId('failing-security'),
          name: 'Failing Security',
          run: vi.fn().mockRejectedValue(new Error('failed')),
        },
        'security',
      );
      runner.registerAspect(makeAspect('prettier', 90), 'quality');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await runner.run(makeContext({ securityScoreCap: 50 }));

      expect(result.overallScore).toBe(90);
    });

    it('does not cap the score for a critical issue about the tooling of a security aspect', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(
        {
          id: makeAspectId('security-check'),
          name: 'Security Check',
          run: vi.fn().mockResolvedValue({
            ...makeAspectResult('security-check', 90),
            issues: [
              { severity: 'critical', message: 'npm audit did not run', isExecutionFailure: true },
            ],
          }),
        },
        'security',
      );

      const result = await runner.run(makeContext({ securityScoreCap: 50 }));

      expect(result.overallScore).toBe(90);
    });

    it('keeps a failed aspect out of the score history entry', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(
        {
          id: makeAspectId('failing-aspect'),
          name: 'Failing Aspect',
          run: vi.fn().mockRejectedValue(new Error('failed')),
        },
        'quality',
      );
      runner.registerAspect(makeAspect('prettier', 80), 'quality');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const entry = createHistoryEntry(await runner.run(makeContext()));

      expect(entry.overallScore).toBe(80);
      expect(entry.aspects.map((aspect) => aspect.aspectId)).toEqual(['prettier']);
    });

    it('omits failedAspects when every aspect produced a result', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('prettier', 80), 'quality');

      const result = await runner.run(makeContext());

      expect(result).not.toHaveProperty('failedAspects');
    });

    it('retries an AI aspect once after an error before it counts as failed', async () => {
      const runner = new AuditRunner();
      const run = vi
        .fn()
        .mockRejectedValueOnce(new Error('overloaded'))
        .mockResolvedValueOnce(makeAspectResult('ai-aspect', 70));
      runner.registerAspect(
        { id: makeAspectId('ai-aspect'), name: 'AI Aspect', aiMode: 'required', run },
        'quality',
      );

      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const result = await runner.run({ ...makeContext(), aiService: makeIdleAiService() });

      expect(run).toHaveBeenCalledTimes(2);
      expect(result.aspects[0]?.score).toBe(70);
      expect(result).not.toHaveProperty('failedAspects');
      expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('after an error: overloaded'));
    });

    it('reports an AI aspect as failed when the retry fails too', async () => {
      const runner = new AuditRunner();
      const run = vi.fn().mockRejectedValue(new Error('overloaded'));
      runner.registerAspect(
        { id: makeAspectId('ai-aspect'), name: 'AI Aspect', aiMode: 'optional', run },
        'quality',
      );

      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await runner.run({ ...makeContext(), aiService: makeIdleAiService() });

      expect(run).toHaveBeenCalledTimes(2);
      expect(result.failedAspects?.[0]?.reason).toBe('overloaded');
    });

    it('does not retry an AI aspect whose failure is marked as not retryable', async () => {
      const runner = new AuditRunner();
      const batchLost = Object.assign(new Error('Lost track of AI batch batch_1'), {
        isRetryable: false,
      });
      // Wrapped by the aspect: the marker is found through `cause`.
      const run = vi.fn().mockRejectedValue(new Error('AI analysis failed', { cause: batchLost }));
      runner.registerAspect(
        { id: makeAspectId('ai-aspect'), name: 'AI Aspect', aiMode: 'required', run },
        'quality',
      );

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await runner.run({ ...makeContext(), aiService: makeIdleAiService() });

      expect(run).toHaveBeenCalledTimes(1);
      expect(result.failedAspects?.[0]?.reason).toBe('AI analysis failed');
    });

    it('does not retry an aspect that is not using AI', async () => {
      const runner = new AuditRunner();
      const run = vi.fn().mockRejectedValue(new Error('broken'));
      const optionalRun = vi.fn().mockRejectedValue(new Error('broken'));
      runner.registerAspect({ id: makeAspectId('static'), name: 'Static', run }, 'quality');
      runner.registerAspect(
        {
          id: makeAspectId('optional-ai'),
          name: 'Optional AI',
          aiMode: 'optional',
          run: optionalRun,
        },
        'quality',
      );

      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const result = await runner.run(makeContext());

      expect(run).toHaveBeenCalledTimes(1);
      expect(optionalRun).toHaveBeenCalledTimes(1);
      expect(result.failedAspects).toHaveLength(2);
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

    it('sets isPullRequestMode from context', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-check', 80), 'quality');

      const context = makeContext();
      const result = await runner.run(context);
      expect(result.isPullRequestMode).toBe(false);
    });

    it('records the diff base of a PR review in the result', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-check', 80), 'quality');
      const pullRequestDiffBase = {
        baseRef: 'main',
        headRef: 'HEAD',
        commit: 'a'.repeat(40),
        isMergeBase: true,
      };

      const result = await runner.run({
        ...makeContext(),
        isPullRequestMode: true,
        getPullRequestDiffBase: vi.fn().mockResolvedValue(pullRequestDiffBase),
      });
      const resultWithoutDiffBase = await runner.run(makeContext());

      expect(result.pullRequestDiffBase).toEqual(pullRequestDiffBase);
      expect(resultWithoutDiffBase).not.toHaveProperty('pullRequestDiffBase');
    });
  });

  describe('parallel execution', () => {
    it('runs aspects concurrently up to the configured concurrency limit', async () => {
      const runner = new AuditRunner();
      const concurrency = 2;
      const activeAtSameTime: Array<number> = [];
      let currentlyActive = 0;

      const trackConcurrency = async (aspectId: string): Promise<AspectResult> => {
        currentlyActive++;
        activeAtSameTime.push(currentlyActive);
        await new Promise<void>((resolve) => {
          setTimeout(resolve, 10);
        });
        currentlyActive--;
        return makeAspectResult(aspectId, 100);
      };

      // Register 4 aspects that each track how many are running concurrently
      const aspectIds = ['aspect-0', 'aspect-1', 'aspect-2', 'aspect-3'];
      for (const aspectId of aspectIds) {
        runner.registerAspect(
          {
            id: makeAspectId(aspectId),
            name: aspectId,
            run: vi.fn().mockImplementation(() => trackConcurrency(aspectId)),
          },
          'quality',
        );
      }

      await runner.run(makeContext({ concurrency }));

      // With concurrency=2, at most 2 aspects should run at the same time
      expect(Math.max(...activeAtSameTime)).toBeLessThanOrEqual(concurrency);
      // At least 2 aspects should have run simultaneously
      expect(Math.max(...activeAtSameTime)).toBeGreaterThanOrEqual(2);
    });

    it('preserves result order regardless of aspect completion order', async () => {
      const runner = new AuditRunner();

      // Aspect 1 is slow, aspect 2 is fast — result order should match registration order
      runner.registerAspect(
        {
          id: makeAspectId('slow-aspect'),
          name: 'Slow Aspect',
          run: vi.fn().mockImplementation(async () => {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 20);
            });
            return makeAspectResult('slow-aspect', 40);
          }),
        },
        'quality',
      );
      runner.registerAspect(
        {
          id: makeAspectId('fast-aspect'),
          name: 'Fast Aspect',
          run: vi.fn().mockImplementation(async () => {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 1);
            });
            return makeAspectResult('fast-aspect', 80);
          }),
        },
        'quality',
      );

      const result = await runner.run(makeContext({ concurrency: 2 }));

      expect(result.aspects[0]?.aspectId).toBe('slow-aspect');
      expect(result.aspects[1]?.aspectId).toBe('fast-aspect');
    });

    it('runs all aspects when concurrency equals total aspects', async () => {
      const runner = new AuditRunner();
      const aspectCount = 3;
      for (let index = 0; index < aspectCount; index++) {
        runner.registerAspect(makeAspect(`aspect-${index.toString()}`, 80), 'quality');
      }

      const result = await runner.run(makeContext({ concurrency: aspectCount }));
      expect(result.aspects).toHaveLength(aspectCount);
    });
  });

  describe('timeout handling', () => {
    it('reports an aspect that exceeds its timeout as failed instead of as a result', async () => {
      vi.useFakeTimers();

      const runner = new AuditRunner();
      const hangingAspect: AuditAspect = {
        id: makeAspectId('hanging-aspect'),
        name: 'Hanging Aspect',
        run: vi.fn().mockImplementation(
          () =>
            new Promise<AspectResult>(() => {
              // intentionally never resolves
            }),
        ),
      };
      runner.registerAspect(hangingAspect, 'quality');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const timeoutMs = 5000;
      const runPromise = runner.run(makeContext({ aspectTimeoutMs: timeoutMs, concurrency: 1 }));

      // Advance timers past the timeout
      await vi.advanceTimersByTimeAsync(timeoutMs + 100);

      const result = await runPromise;

      expect(result.aspects).toHaveLength(0);
      expect(result.failedAspects).toEqual([
        {
          aspectId: 'hanging-aspect',
          aspectName: 'Hanging Aspect',
          reason: 'Timed out after 5s',
          isTimeout: true,
        },
      ]);

      vi.useRealTimers();
    });

    it('includes timeout duration in the summary message', async () => {
      vi.useFakeTimers();

      const runner = new AuditRunner();
      runner.registerAspect(
        {
          id: makeAspectId('slow-aspect'),
          name: 'Slow Aspect',
          run: vi.fn().mockImplementation(
            () =>
              new Promise<AspectResult>(() => {
                // intentionally never resolves
              }),
          ),
        },
        'quality',
      );

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const timeoutMs = 10_000;
      const runPromise = runner.run(makeContext({ aspectTimeoutMs: timeoutMs, concurrency: 1 }));
      await vi.advanceTimersByTimeAsync(timeoutMs + 100);
      const result = await runPromise;

      expect(result.failedAspects?.[0]?.reason).toBe('Timed out after 10s');

      vi.useRealTimers();
    });

    it('completes successful aspects even when another times out', async () => {
      vi.useFakeTimers();

      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('fast-aspect', 90), 'quality');
      runner.registerAspect(
        {
          id: makeAspectId('hanging-aspect'),
          name: 'Hanging Aspect',
          run: vi.fn().mockImplementation(
            () =>
              new Promise<AspectResult>(() => {
                // intentionally never resolves
              }),
          ),
        },
        'quality',
      );

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const timeoutMs = 5000;
      const runPromise = runner.run(makeContext({ aspectTimeoutMs: timeoutMs, concurrency: 2 }));
      await vi.advanceTimersByTimeAsync(timeoutMs + 100);
      const result = await runPromise;

      expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual(['fast-aspect']);
      expect(result.aspects[0]?.score).toBe(90);
      expect(result.overallScore).toBe(90);
      expect(result.failedAspects?.map((aspect) => aspect.aspectId)).toEqual(['hanging-aspect']);
    });
  });

  describe('per-aspect timeout resolution', () => {
    afterEach((): void => {
      vi.useRealTimers();
    });

    it('uses higher default timeout for AI-powered aspects', async () => {
      vi.useFakeTimers();

      const runner = new AuditRunner();
      runner.registerAspect(makeHangingAspect('ai-aspect', { aiMode: 'required' }), 'architecture');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const runPromise = runner.run(makeContext({ concurrency: 1 }));

      // Advance past the default 180s — AI aspect should NOT have timed out yet
      await vi.advanceTimersByTimeAsync(180_000 + 100);

      // Advance to 300s — AI aspect default timeout
      await vi.advanceTimersByTimeAsync(120_000);

      const result = await runPromise;

      expect(result.aspects).toHaveLength(0);
      expect(result.failedAspects?.[0]?.reason).toBe('Timed out after 300s');
    });

    it('uses global default timeout for non-AI aspects', async () => {
      vi.useFakeTimers();

      const runner = new AuditRunner();
      runner.registerAspect(makeHangingAspect('regular-aspect'), 'quality');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const runPromise = runner.run(makeContext({ concurrency: 1 }));

      await vi.advanceTimersByTimeAsync(180_000 + 100);

      const result = await runPromise;

      expect(result.aspects).toHaveLength(0);
      expect(result.failedAspects?.[0]?.reason).toBe('Timed out after 180s');
    });

    it('uses aiAspectTimeoutMs config for AI aspects when provided', async () => {
      vi.useFakeTimers();

      const runner = new AuditRunner();
      runner.registerAspect(makeHangingAspect('ai-aspect', { aiMode: 'required' }), 'architecture');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const runPromise = runner.run(makeContext({ aiAspectTimeoutMs: 120_000, concurrency: 1 }));

      await vi.advanceTimersByTimeAsync(120_000 + 100);

      const result = await runPromise;

      expect(result.aspects).toHaveLength(0);
      expect(result.failedAspects?.[0]?.reason).toBe('Timed out after 120s');
    });

    it('uses per-aspect timeout override over AI default', async () => {
      vi.useFakeTimers();

      const runner = new AuditRunner();
      runner.registerAspect(makeHangingAspect('ai-aspect', { aiMode: 'required' }), 'architecture');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const runPromise = runner.run(
        makeContext({
          aspectTimeouts: { 'ai-aspect': 30_000 },
          concurrency: 1,
        }),
      );

      await vi.advanceTimersByTimeAsync(30_000 + 100);

      const result = await runPromise;

      expect(result.aspects).toHaveLength(0);
      expect(result.failedAspects?.[0]?.reason).toBe('Timed out after 30s');
    });

    it('uses per-aspect timeout override for non-AI aspects', async () => {
      vi.useFakeTimers();

      const runner = new AuditRunner();
      runner.registerAspect(makeHangingAspect('slow-aspect'), 'quality');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const runPromise = runner.run(
        makeContext({
          aspectTimeouts: { 'slow-aspect': 90_000 },
          concurrency: 1,
        }),
      );

      await vi.advanceTimersByTimeAsync(90_000 + 100);

      const result = await runPromise;

      expect(result.aspects).toHaveLength(0);
      expect(result.failedAspects?.[0]?.reason).toBe('Timed out after 90s');
    });

    it('allows AI and non-AI aspects to have different timeouts in same run', async () => {
      vi.useFakeTimers();

      const runner = new AuditRunner();
      runner.registerAspect(makeHangingAspect('regular-aspect'), 'quality');
      runner.registerAspect(makeHangingAspect('ai-aspect', { aiMode: 'required' }), 'architecture');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const runPromise = runner.run(makeContext({ concurrency: 2 }));

      // After 180s, the regular aspect should time out but the AI aspect should still be running
      await vi.advanceTimersByTimeAsync(180_000 + 100);

      // After 300s total, the AI aspect should also time out
      await vi.advanceTimersByTimeAsync(120_000);

      const result = await runPromise;

      const regularResult = result.failedAspects?.find((a) => a.aspectId === 'regular-aspect');
      const aiResult = result.failedAspects?.find((a) => a.aspectId === 'ai-aspect');

      expect(regularResult?.reason).toBe('Timed out after 180s');
      expect(aiResult?.reason).toBe('Timed out after 300s');
    });

    it('completes AI aspect normally when it finishes before timeout', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAiAspect('ai-aspect', 85), 'architecture');

      const result = await runner.run(makeContext({ concurrency: 1 }));

      expect(result.aspects[0]?.score).toBe(85);
    });
  });

  describe('filesScanned', () => {
    it('includes sorted file list in result', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-1', 80), 'quality');

      const result = await runner.run(makeContext({}, ['src/b.ts', 'src/a.ts', 'README.md']));
      expect(result.filesScanned).toEqual(['README.md', 'src/a.ts', 'src/b.ts']);
    });

    it('returns empty array when no files exist', async () => {
      const runner = new AuditRunner();
      const result = await runner.run(makeContext());
      expect(result.filesScanned).toEqual([]);
    });

    it('reports only changed files in pull request mode', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-1', 80), 'quality');

      const context: AuditContext = {
        ...makeContext({}, ['src/a.ts', 'src/b.ts', 'src/c.ts', 'README.md']),
        isPullRequestMode: true,
        getChangedFiles: vi.fn().mockResolvedValue(['/test/src/b.ts', 'src/a.ts']),
      };

      const result = await runner.run(context);
      expect(result.filesScanned).toEqual(['src/a.ts', 'src/b.ts']);
    });
  });

  describe('diff-aware severity weighting in PR mode', () => {
    const diff = [
      'diff --git a/src/changed.ts b/src/changed.ts',
      '--- a/src/changed.ts',
      '+++ b/src/changed.ts',
      '@@ -10,1 +10,2 @@',
      '+const added = 1;',
      '+const alsoAdded = 2;',
    ].join('\n');

    function makeAspectWithIssues(issues: ReadonlyArray<AspectResult['issues'][number]>): {
      readonly aspect: AuditAspect;
    } {
      return {
        aspect: {
          id: makeAspectId('diff-aware-test'),
          name: 'diff-aware-test',
          run: vi.fn().mockResolvedValue({ ...makeAspectResult('diff-aware-test', 80), issues }),
        },
      };
    }

    it('demotes issues outside the diff and keeps issues inside it in PR mode', async () => {
      const runner = new AuditRunner();
      const { aspect } = makeAspectWithIssues([
        { severity: 'high', message: 'In diff', filePath: 'src/changed.ts', line: 11 },
        { severity: 'high', message: 'Pre-existing', filePath: 'src/changed.ts', line: 99 },
      ]);
      runner.registerAspect(aspect);

      const context: AuditContext = {
        ...makeContext(),
        isPullRequestMode: true,
        getDiff: vi.fn().mockResolvedValue(diff),
      };

      const result = await runner.run(context);
      const issues = result.aspects[0]?.issues ?? [];
      expect(issues.find((issue) => issue.message === 'In diff')?.severity).toBe('high');
      expect(issues.find((issue) => issue.message === 'Pre-existing')?.severity).toBe('medium');
    });

    it('does not apply diff-aware weighting outside PR mode', async () => {
      const runner = new AuditRunner();
      const { aspect } = makeAspectWithIssues([
        { severity: 'high', message: 'Pre-existing', filePath: 'src/changed.ts', line: 99 },
      ]);
      runner.registerAspect(aspect);

      const context: AuditContext = {
        ...makeContext(),
        getDiff: vi.fn().mockResolvedValue(diff),
      };

      const result = await runner.run(context);
      expect(result.aspects[0]?.issues[0]?.severity).toBe('high');
    });

    it('still applies the security score cap for a critical issue outside the diff', async () => {
      const runner = new AuditRunner();
      const { aspect } = makeAspectWithIssues([
        { severity: 'critical', message: 'Pre-existing critical', filePath: 'src/other.ts' },
      ]);
      runner.registerAspect(aspect, 'security');

      const context: AuditContext = {
        ...makeContext({ securityScoreCap: 50 }),
        isPullRequestMode: true,
        getDiff: vi.fn().mockResolvedValue(diff),
      };

      const result = await runner.run(context);
      // The issue is demoted to 'high' in the report, but the cap must still have
      // fired based on the original 'critical' severity.
      expect(result.overallScore).toBeLessThanOrEqual(50);
      expect(result.aspects[0]?.issues[0]?.severity).toBe('high');
    });
  });

  describe('skipped by the aspect itself', () => {
    it('lists an aspect that throws AspectSkippedError as skipped, not failed or scored', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-1', 80), 'quality');
      runner.registerAspect(
        {
          id: makeAspectId('typescript'),
          name: 'TypeScript Configuration',
          run: vi.fn().mockRejectedValue(new AspectSkippedError('TypeScript is not installed')),
        },
        'typescript',
      );

      const result = await runner.run(makeContext());

      expect(result.skippedAspects).toEqual([
        {
          aspectId: 'typescript',
          aspectName: 'TypeScript Configuration',
          reason: 'TypeScript is not installed',
        },
      ]);
      expect(result.failedAspects).toBeUndefined();
      expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual(['quality-1']);
      expect(result.overallScore).toBe(80);
    });
  });

  describe('result caching', () => {
    it('skips re-running an aspect on a cache hit', async () => {
      const runner = new AuditRunner();
      const aspect = makeAspect('quality-1', 80);
      runner.registerAspect(aspect, 'quality');

      const context = makeContext({}, ['src/a.ts']);
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(1);

      const result = await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(1);
      expect(result.aspects[0]?.score).toBe(80);
    });

    it('re-runs an AI aspect when its prompt version changes', async () => {
      const runner = new AuditRunner();
      const run = vi.fn().mockResolvedValue(makeAspectResult('naming-analysis', 70));
      runner.registerAspect(
        { id: makeAspectId('naming-analysis'), name: 'Naming', aiMode: 'optional', run },
        'quality',
      );
      const context = { ...makeContext({}, ['src/a.ts']), aiService: makeIdleAiService() };
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');
      const cache = await ResultCache.load('/nonexistent/cache.json');
      const versions = aiPromptVersions as Record<string, AiPromptVersion>;
      const recorded = versions['naming-analysis'];
      if (recorded === undefined) throw new Error('naming-analysis has no prompt version');

      await runner.run(context, { cache });
      await runner.run(context, { cache });
      expect(run).toHaveBeenCalledTimes(1);

      try {
        versions['naming-analysis'] = { ...recorded, version: recorded.version + 1 };
        await runner.run(context, { cache });
      } finally {
        versions['naming-analysis'] = recorded;
      }
      expect(run).toHaveBeenCalledTimes(2);
    });

    it('does not cache a result whose AI analysis is incomplete', async () => {
      const runner = new AuditRunner();
      const aspect: AuditAspect = {
        ...makeAspect('ai-1', 80),
        run: vi.fn().mockResolvedValue({
          ...makeAspectResult('ai-1', 80),
          aiCoverage: {
            analysedChunkCount: 1,
            totalChunkCount: 2,
            isTruncated: false,
            invalidItemCount: 0,
          },
        }),
      };
      runner.registerAspect(aspect, 'quality');

      const context = makeContext({}, ['src/a.ts']);
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      await runner.run(context, { cache });

      expect(aspect.run).toHaveBeenCalledTimes(2);
    });

    it('always re-runs an aspect that opts out of result caching', async () => {
      const runner = new AuditRunner();
      const aspect: AuditAspect = { ...makeAspect('side-effecting', 80), isResultCacheable: false };
      runner.registerAspect(aspect, 'quality');

      const context = makeContext({}, ['src/a.ts']);
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      await runner.run(context, { cache });

      expect(aspect.run).toHaveBeenCalledTimes(2);
    });

    it('re-runs an aspect when the file content changes', async () => {
      const runner = new AuditRunner();
      const aspect = makeAspect('quality-1', 80);
      runner.registerAspect(aspect, 'quality');

      const context = makeContext({}, ['src/a.ts']);
      const readFileMock = context.readFile as ReturnType<typeof vi.fn>;
      readFileMock.mockResolvedValue('content-v1');

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(1);

      readFileMock.mockResolvedValue('content-v2');
      await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(2);
    });

    it('re-runs an aspect when the config changes', async () => {
      const runner = new AuditRunner();
      const aspect = makeAspect('quality-1', 80);
      runner.registerAspect(aspect, 'quality');

      const context = makeContext({ concurrency: 1 }, ['src/a.ts']);
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(1);

      const changedConfigContext = makeContext({ concurrency: 2 }, ['src/a.ts']);
      (changedConfigContext.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');
      await runner.run(changedConfigContext, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(2);
    });

    it('does not use the cache when no cache option is passed', async () => {
      const runner = new AuditRunner();
      const aspect = makeAspect('quality-1', 80);
      runner.registerAspect(aspect, 'quality');

      const context = makeContext({}, ['src/a.ts']);
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      await runner.run(context);
      await runner.run(context);
      expect(aspect.run).toHaveBeenCalledTimes(2);
    });

    it('does not use the cache in pull request mode', async () => {
      const runner = new AuditRunner();
      const aspect = makeAspect('quality-1', 80);
      runner.registerAspect(aspect, 'quality');

      const context: AuditContext = {
        ...makeContext({}, ['src/a.ts']),
        isPullRequestMode: true,
      };
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(2);
    });

    it('does not cache a result when the aspect throws', async () => {
      const runner = new AuditRunner();
      const failingAspect: AuditAspect = {
        id: makeAspectId('failing-aspect'),
        name: 'Failing Aspect',
        run: vi.fn().mockRejectedValue(new Error('boom')),
      };
      runner.registerAspect(failingAspect, 'quality');

      const context = makeContext({}, ['src/a.ts']);
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      vi.spyOn(console, 'error').mockImplementation(() => undefined);

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      await runner.run(context, { cache });
      expect(failingAspect.run).toHaveBeenCalledTimes(2);
    });

    it('lists aspects served from the cache with the time their result was computed', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-1', 80), 'quality');

      const context = makeContext({}, ['src/a.ts']);
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      const cache = await ResultCache.load('/nonexistent/cache.json');
      const firstRun = await runner.run(context, { cache });
      expect(firstRun.cachedAspects).toBeUndefined();

      const secondRun = await runner.run(context, { cache });
      expect(secondRun.cachedAspects).toHaveLength(1);
      const cachedAspect = secondRun.cachedAspects?.[0];
      expect(cachedAspect?.aspectId).toBe('quality-1');
      expect(cachedAspect?.aspectName).toBe('quality-1');
      expect(Number.isNaN(Date.parse(cachedAspect?.cachedAt ?? ''))).toBe(false);
    });

    it('re-runs an aspect with a TTL once its cached result is older than the TTL', async () => {
      const runner = new AuditRunner();
      const aspect: AuditAspect = { ...makeAspect('npm-audit', 90), cacheTtlMs: 60_000 };
      runner.registerAspect(aspect, 'security');

      const context = makeContext({}, ['package-lock.json']);
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      const cache = await ResultCache.load('/nonexistent/cache.json');
      const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
      await runner.run(context, { cache });
      nowSpy.mockReturnValue(1_000_000 + 60_000);
      await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(1);

      nowSpy.mockReturnValue(1_000_000 + 60_001);
      await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(2);
    });

    it('re-runs a history-based aspect when HEAD changes', async () => {
      const runner = new AuditRunner();
      const historyAspect: AuditAspect = {
        ...makeAspect('secrets', 90),
        cacheInputs: ['git-head'],
      };
      const fileAspect = makeAspect('quality-1', 80);
      runner.registerAspect(historyAspect, 'security');
      runner.registerAspect(fileAspect, 'quality');

      const context = makeContext({}, ['src/a.ts']);
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');
      const runCommandMock = context.runCommand as ReturnType<typeof vi.fn>;
      runCommandMock.mockResolvedValue({ stdout: 'aaa111\n', stderr: '', exitCode: 0 });

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      await runner.run(context, { cache });
      expect(historyAspect.run).toHaveBeenCalledTimes(1);

      runCommandMock.mockResolvedValue({ stdout: 'bbb222\n', stderr: '', exitCode: 0 });
      await runner.run(context, { cache });
      expect(historyAspect.run).toHaveBeenCalledTimes(2);
      // An aspect that only reads files is not affected by a new commit.
      expect(fileAspect.run).toHaveBeenCalledTimes(1);
      expect(runCommandMock).toHaveBeenCalledWith('git', ['rev-parse', 'HEAD']);
    });

    it('re-runs a lockfile-based aspect when the resolved lockfile changes', async () => {
      const runner = new AuditRunner();
      const lockfileAspect: AuditAspect = {
        ...makeAspect('dependency-freshness', 90),
        cacheInputs: ['lockfile'],
      };
      runner.registerAspect(lockfileAspect, 'architecture');

      // The lockfile is not one of the scanned files, as for a monorepo-root lockfile.
      const context = makeContext({}, ['src/a.ts']);
      let lockfileContent = '{"lockfileVersion":3}';
      vi.mocked(context.fileExists).mockImplementation(
        async (filePath) => filePath === 'package-lock.json',
      );
      vi.mocked(context.readFile).mockImplementation(async (filePath) =>
        filePath === 'package-lock.json' ? lockfileContent : 'content',
      );

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      await runner.run(context, { cache });
      expect(lockfileAspect.run).toHaveBeenCalledTimes(1);

      lockfileContent = '{"lockfileVersion":3,"packages":{}}';
      await runner.run(context, { cache });
      expect(lockfileAspect.run).toHaveBeenCalledTimes(2);
    });

    it('re-runs a compiler-config aspect when an extended config outside the project changes', async () => {
      const runner = new AuditRunner();
      const graphAspect: AuditAspect = {
        ...makeAspect('circular-dependency', 90),
        cacheInputs: ['compiler-config'],
      };
      runner.registerAspect(graphAspect, 'quality');

      const context = makeContext({}, ['src/a.ts', 'tsconfig.json']);
      let baseConfig = '{"compilerOptions":{"paths":{"@/*":["./src/*"]}}}';
      vi.mocked(context.readFile).mockImplementation(async (filePath) => {
        if (filePath === 'tsconfig.json') return '{"extends":"../../tsconfig.base.json"}';
        return filePath === '../../tsconfig.base.json' ? baseConfig : 'content';
      });

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      await runner.run(context, { cache });
      expect(graphAspect.run).toHaveBeenCalledTimes(1);

      baseConfig = '{"compilerOptions":{"paths":{"@/*":["./lib/*"]}}}';
      await runner.run(context, { cache });
      expect(graphAspect.run).toHaveBeenCalledTimes(2);
    });

    it('runs an aspect uncached when its cache input cannot be resolved', async () => {
      const runner = new AuditRunner();
      const lockfileAspect: AuditAspect = {
        ...makeAspect('dependency-freshness', 90),
        cacheInputs: ['lockfile'],
      };
      const fileAspect = makeAspect('quality-1', 80);
      runner.registerAspect(lockfileAspect, 'architecture');
      runner.registerAspect(fileAspect, 'quality');

      const context = makeContext({}, ['src/a.ts']);
      vi.mocked(context.fileExists).mockImplementation(
        async (filePath) => filePath === 'package-lock.json',
      );
      vi.mocked(context.readFile).mockImplementation(async (filePath) => {
        if (filePath === 'package-lock.json') throw new Error('EACCES');
        return 'content';
      });

      const cache = await ResultCache.load('/nonexistent/cache.json');
      const result = await runner.run(context, { cache });
      await runner.run(context, { cache });

      expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual([
        'dependency-freshness',
        'quality-1',
      ]);
      expect(lockfileAspect.run).toHaveBeenCalledTimes(2);
      expect(fileAspect.run).toHaveBeenCalledTimes(1);
    });

    it('re-runs an AI aspect when the AI model changes', async () => {
      const runner = new AuditRunner();
      const aspect = makeAiAspect('ai-quality', 70);
      runner.registerAspect(aspect, 'quality');

      let configuration = 'anthropic:claude-sonnet-5:medium';
      const aiService: AiService = {
        generate: vi.fn().mockResolvedValue('{}'),
        describeConfiguration: () => configuration,
        setModel: vi.fn(),
        setEffort: vi.fn(),
        getAvailableModels: vi.fn().mockResolvedValue([]),
      };
      const context: AuditContext = { ...makeContext({}, ['src/a.ts']), aiService };
      (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');

      const cache = await ResultCache.load('/nonexistent/cache.json');
      await runner.run(context, { cache });
      await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(1);

      configuration = 'anthropic:claude-opus-5:medium';
      await runner.run(context, { cache });
      expect(aspect.run).toHaveBeenCalledTimes(2);
    });
  });

  describe('quality debt', () => {
    it('computes qualityDebt in PR mode', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(
        {
          id: makeAspectId('debt-test'),
          name: 'debt-test',
          run: vi.fn().mockResolvedValue({
            ...makeAspectResult('debt-test', 80),
            issues: [{ severity: 'critical', message: 'Critical issue', confidence: 'high' }],
          }),
        },
        'security',
      );

      const context: AuditContext = {
        ...makeContext(),
        isPullRequestMode: true,
        getDiff: vi.fn().mockResolvedValue(''),
      };

      const result = await runner.run(context);
      expect(result.qualityDebt?.overall).toBeGreaterThan(0);
      expect(result.qualityDebt?.byCategory.security).toBeGreaterThan(0);
    });

    it('computes the type-safety delta of the PR diff when a type-safety aspect ran', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('typescript-casting', 90), 'typescript');
      const diff = [
        'diff --git a/src/a.ts b/src/a.ts',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1 +1,2 @@',
        '-const a = b;',
        '+const a = b as any;',
        '+const c = d!.e;',
      ].join('\n');
      const context: AuditContext = {
        ...makeContext({}, ['src/a.ts']),
        isPullRequestMode: true,
        getDiff: vi.fn().mockResolvedValue(diff),
      };

      const result = await runner.run(context);

      expect(result.typeSafetyDelta).toEqual({
        anyUsages: 1,
        typeAssertions: 0,
        nonNullAssertions: 1,
      });
    });

    it("counts only the audited project's files of a monorepo diff", async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('typescript-casting', 90), 'typescript');
      const diff = [
        'diff --git a/packages/web/src/a.ts b/packages/web/src/a.ts',
        '@@ -1 +1 @@',
        '+const a = b as any;',
        'diff --git a/packages/api/src/b.ts b/packages/api/src/b.ts',
        '@@ -1 +1 @@',
        '-const c = d as any;',
        '+const c = d!.e;',
      ].join('\n');
      const context: AuditContext = {
        ...makeContext({}, ['src/a.ts']),
        projectRoot: '/repo/packages/web',
        monorepoRoot: '/repo',
        isPullRequestMode: true,
        getDiff: vi.fn().mockResolvedValue(diff),
      };

      const result = await runner.run(context);

      expect(result.typeSafetyDelta).toEqual({
        anyUsages: 1,
        typeAssertions: 0,
        nonNullAssertions: 0,
      });
    });

    it('leaves the type-safety delta out when the diff is empty, as on a git failure', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('typescript-casting', 90), 'typescript');
      const result = await runner.run({
        ...makeContext({}, ['src/a.ts']),
        isPullRequestMode: true,
        getDiff: vi.fn().mockResolvedValue(''),
      });

      expect(result.typeSafetyDelta).toBeUndefined();
    });

    it('leaves the type-safety delta out without a type-safety aspect or outside PR mode', async () => {
      const prRunner = new AuditRunner();
      prRunner.registerAspect(makeAspect('quality-1', 90), 'quality');
      const prResult = await prRunner.run({
        ...makeContext(),
        isPullRequestMode: true,
        getDiff: vi.fn().mockResolvedValue(''),
      });
      const fullRunner = new AuditRunner();
      fullRunner.registerAspect(makeAspect('typescript-casting', 90), 'typescript');
      const fullResult = await fullRunner.run(makeContext());

      expect(prResult.typeSafetyDelta).toBeUndefined();
      expect(fullResult.typeSafetyDelta).toBeUndefined();
    });

    it('does not compute qualityDebt outside PR mode', async () => {
      const runner = new AuditRunner();
      runner.registerAspect(makeAspect('quality-1', 80), 'quality');

      const result = await runner.run(makeContext());
      expect(result.qualityDebt).toBeUndefined();
    });
  });

  afterEach((): void => {
    vi.restoreAllMocks();
  });
});

describe('AuditRunner timing profile', () => {
  it('leaves timings out unless profiling is requested', async () => {
    const runner = new AuditRunner();
    runner.registerAspect(makeAspect('quality-1', 80), 'quality');

    const result = await runner.run(makeContext());

    expect(result.aspectTimings).toBeUndefined();
  });

  it('records a timing per aspect in run order, including failed aspects', async () => {
    const runner = new AuditRunner();
    runner.registerAspect(makeAspect('quality-1', 80), 'quality');
    runner.registerAspect(
      {
        id: makeAspectId('broken'),
        name: 'broken',
        run: vi.fn().mockRejectedValue(new Error('run broke')),
      },
      'quality',
    );

    const result = await runner.run(makeContext(), { shouldProfileTimings: true });

    expect(result.aspectTimings?.map((timing) => timing.aspectId)).toEqual(['quality-1', 'broken']);
    expect(result.aspectTimings?.every((timing) => !timing.isCached)).toBe(true);
  });

  it('times the AI calls an aspect makes through its context', async () => {
    const generate = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          setTimeout(() => {
            resolve('response');
          }, 30);
        }),
    );
    const context: AuditContext = {
      ...makeContext(),
      aiService: {
        generate,
        setModel: vi.fn(),
        setEffort: vi.fn(),
        getAvailableModels: vi.fn().mockResolvedValue([]),
      },
    };
    const runner = new AuditRunner();
    runner.registerAspect({
      id: makeAspectId('ai-aspect'),
      name: 'ai-aspect',
      aiMode: 'required',
      run: async (aspectContext: AuditContext): Promise<AspectResult> => {
        await aspectContext.aiService?.generate('prompt');
        return makeAspectResult('ai-aspect', 70);
      },
    });

    const result = await runner.run(context, { shouldProfileTimings: true });

    expect(generate).toHaveBeenCalledWith('prompt', undefined);
    const [timing] = result.aspectTimings ?? [];
    expect(timing?.aiDurationMs).toBeGreaterThan(0);
    expect(timing?.aiDurationMs).toBeLessThanOrEqual(timing?.durationMs ?? 0);
  });

  it('reports the AI wait of an aspect that times out during an AI call', async () => {
    const context: AuditContext = {
      ...makeContext({ aspectTimeouts: { 'stuck-ai': 50 } }),
      aiService: {
        generate: vi.fn(
          () =>
            new Promise<string>(() => {
              // intentionally never resolves
            }),
        ),
        setModel: vi.fn(),
        setEffort: vi.fn(),
        getAvailableModels: vi.fn().mockResolvedValue([]),
      },
    };
    const runner = new AuditRunner();
    runner.registerAspect({
      id: makeAspectId('stuck-ai'),
      name: 'stuck-ai',
      aiMode: 'required',
      run: async (aspectContext: AuditContext): Promise<AspectResult> => {
        await aspectContext.aiService?.generate('prompt');
        return makeAspectResult('stuck-ai', 70);
      },
    });

    const result = await runner.run(context, { shouldProfileTimings: true });

    expect(result.failedAspects?.[0]?.isTimeout).toBe(true);
    const [timing] = result.aspectTimings ?? [];
    expect(timing?.aiDurationMs).toBeGreaterThanOrEqual(40);
    expect(timing?.aiDurationMs).toBeLessThanOrEqual(timing?.durationMs ?? 0);
  });

  it('marks an aspect served from the cache', async () => {
    const runner = new AuditRunner();
    runner.registerAspect(makeAspect('quality-1', 80), 'quality');
    const context = makeContext({}, ['src/a.ts']);
    (context.readFile as ReturnType<typeof vi.fn>).mockResolvedValue('content');
    const cache = await ResultCache.load('/nonexistent/cache.json');

    await runner.run(context, { cache });
    const result = await runner.run(context, { cache, shouldProfileTimings: true });

    expect(result.aspectTimings).toEqual([expect.objectContaining({ isCached: true })]);
  });
});

describe('defaultAspectConcurrency', () => {
  it('runs one aspect per CPU, between 2 and 16', () => {
    const expected = Math.min(Math.max(availableParallelism(), 2), 16);

    expect(defaultAspectConcurrency()).toBe(expected);
  });
});

describe('AuditRunner scheduling', () => {
  /** Aspects that record how many of them run at the same time. */
  function makeTrackedAspects(
    prefix: string,
    count: number,
    tracker: { active: number; peak: number },
    extra: Partial<AuditAspect> = {},
    durationMs = 10,
  ): Array<AuditAspect> {
    return Array.from({ length: count }, (_, index) => {
      const id = `${prefix}-${index.toString()}`;
      return {
        id: makeAspectId(id),
        name: id,
        ...extra,
        run: vi.fn().mockImplementation(async () => {
          tracker.active += 1;
          tracker.peak = Math.max(tracker.peak, tracker.active);
          await new Promise<void>((resolve) => {
            setTimeout(resolve, durationMs);
          });
          tracker.active -= 1;
          return makeAspectResult(id, 90);
        }),
      };
    });
  }

  it('runs at most 3 Docker-based aspects at once, whatever the concurrency', async () => {
    const runner = new AuditRunner();
    const docker = { active: 0, peak: 0 };
    for (const aspect of makeTrackedAspects('docker', 6, docker)) {
      runner.registerAspect(aspect, 'eslint', { isDockerRequired: true });
    }

    const result = await runner.run(makeContext({ concurrency: 10 }));

    expect(result.aspects).toHaveLength(6);
    expect(docker.peak).toBe(3);
  });

  it('runs at most 4 AI aspects at once', async () => {
    const runner = new AuditRunner();
    const ai = { active: 0, peak: 0 };
    for (const aspect of makeTrackedAspects('ai', 8, ai, { aiMode: 'required' })) {
      runner.registerAspect(aspect, 'quality');
    }

    await runner.run(makeContext({ concurrency: 10 }));

    expect(ai.peak).toBe(4);
  });

  it('keeps the slot of a timed-out aspect taken while its work still runs', async () => {
    const runner = new AuditRunner();
    const docker = { active: 0, peak: 0 };
    // Each run outlives its 30ms timeout but ends before the 30ms grace period after it.
    for (const aspect of makeTrackedAspects('docker', 6, docker, {}, 45)) {
      runner.registerAspect(aspect, 'eslint', { isDockerRequired: true });
    }

    const result = await runner.run(makeContext({ concurrency: 10, aspectTimeoutMs: 30 }));

    expect(result.failedAspects?.map((aspect) => aspect.reason)).toEqual(
      Array.from({ length: 6 }, () => 'Timed out after 0.03s'),
    );
    expect(docker.peak).toBe(3);
  });

  it('frees the slot of a timed-out aspect that never ends after one more timeout', async () => {
    const runner = new AuditRunner();
    for (let index = 0; index < 4; index += 1) {
      const id = `hung-${index.toString()}`;
      runner.registerAspect(
        {
          id: makeAspectId(id),
          name: id,
          run: vi.fn().mockReturnValue(
            new Promise<never>(() => {
              // Never settles, like a hung request.
            }),
          ),
        },
        'eslint',
        { isDockerRequired: true },
      );
    }

    const result = await runner.run(makeContext({ concurrency: 10, aspectTimeoutMs: 20 }));

    expect(result.failedAspects).toHaveLength(4);
  });

  it('does not limit optional-AI aspects when no AI service is configured', async () => {
    const runner = new AuditRunner();
    const optional = { active: 0, peak: 0 };
    for (const aspect of makeTrackedAspects('optional', 6, optional, { aiMode: 'optional' })) {
      runner.registerAspect(aspect, 'quality');
    }

    await runner.run(makeContext({ concurrency: 10 }));

    expect(optional.peak).toBe(6);
  });

  it('keeps running other aspects while Docker-based aspects wait for a slot', async () => {
    const runner = new AuditRunner();
    const docker = { active: 0, peak: 0 };
    const regular = { active: 0, peak: 0 };
    for (const aspect of makeTrackedAspects('docker', 5, docker)) {
      runner.registerAspect(aspect, 'eslint', { isDockerRequired: true });
    }
    for (const aspect of makeTrackedAspects('regular', 3, regular)) {
      runner.registerAspect(aspect, 'quality');
    }

    const result = await runner.run(makeContext({ concurrency: 6 }));

    expect(docker.peak).toBe(3);
    expect(regular.peak).toBe(3);
    expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual([
      'docker-0',
      'docker-1',
      'docker-2',
      'docker-3',
      'docker-4',
      'regular-0',
      'regular-1',
      'regular-2',
    ]);
  });

  it('shares one parsed file between aspects of the same run', async () => {
    const runner = new AuditRunner();
    const parsed: Array<ReturnType<typeof parseSourceFile>> = [];
    for (const id of ['first', 'second']) {
      runner.registerAspect(
        {
          id: makeAspectId(id),
          name: id,
          run: vi.fn().mockImplementation(async () => {
            await new Promise<void>((resolve) => {
              setTimeout(resolve, 1);
            });
            parsed.push(parseSourceFile('src/shared.ts', 'export const shared = 1;'));
            return makeAspectResult(id, 100);
          }),
        },
        'quality',
      );
    }

    await runner.run(makeContext({ concurrency: 2 }));

    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toBeDefined();
    expect(parsed[1]).toBe(parsed[0]);
    expect(parseSourceFile('src/shared.ts', 'export const shared = 1;')).not.toBe(parsed[0]);
  });
});

describe('AuditRunner concurrent results', () => {
  // Real AST-based aspects over real project code: the shared parse cache and concurrent
  // scheduling must give exactly the results of running each aspect on its own.
  const projectRoot = path.resolve(__dirname, '../..');
  const aspectIds = new Set([
    'async-patterns',
    'component-api-design-quality',
    'error-handling',
    'magic-values',
    'onboarding-readiness',
    'structured-logging-quality',
    'test-quality',
    'todo-comments',
  ]);
  const selectedAspects = getAvailableAspects().filter((aspect) => aspectIds.has(aspect.id));

  async function makeProjectContext(): Promise<FileSystemAuditContext> {
    const files = await fastGlob(['src/core/*.ts', 'src/utils/*.ts'], { cwd: projectRoot });
    return new FileSystemAuditContext(
      projectRoot,
      files.toSorted((first, second) => first.localeCompare(second, 'en')),
    );
  }

  async function runWithConcurrency(concurrency: number): Promise<ReadonlyArray<AspectResult>> {
    const runner = new AuditRunner();
    for (const aspect of selectedAspects) {
      runner.registerAspect(aspect.create(), aspect.category);
    }
    const context = await makeProjectContext();
    context.config = { concurrency };
    const result = await runner.run(context);
    return result.aspects;
  }

  it('matches running every aspect on its own, sequentially and without the runner', async () => {
    expect(selectedAspects).toHaveLength(aspectIds.size);
    const context = await makeProjectContext();
    const isolatedResults: Array<AspectResult> = [];
    for (const aspect of selectedAspects) {
      isolatedResults.push(await aspect.create().run(context));
    }

    const sequentialResults = await runWithConcurrency(1);
    const concurrentResults = await runWithConcurrency(8);

    expect(isolatedResults.some((result) => result.issues.length > 0)).toBe(true);
    expect(sequentialResults).toEqual(isolatedResults);
    expect(concurrentResults).toEqual(isolatedResults);
  }, 120_000);
});

describe('AuditRunner AI usage and budget', () => {
  /** Each call answers on claude-opus-5-5 with 100k input and 10k output tokens: $0.60. */
  function makeAiService(): AiService {
    return {
      generate: vi.fn().mockResolvedValue('{}'),
      generateWithUsage: vi.fn().mockResolvedValue({
        text: '{}',
        usage: { model: 'claude-opus-5-5', inputTokens: 100_000, outputTokens: 10_000 },
      }),
      setModel: vi.fn(),
      setEffort: vi.fn(),
      getAvailableModels: vi.fn().mockResolvedValue([]),
    };
  }

  /** An aspect that makes `callCount` AI calls when it gets an AI service. */
  function makeSpendingAiAspect(
    id: string,
    aiMode: 'optional' | 'required',
    callCount = 1,
  ): AuditAspect & { readonly sawAiService: Array<boolean> } {
    const sawAiService: Array<boolean> = [];
    return {
      id: makeAspectId(id),
      name: id,
      aiMode,
      sawAiService,
      run: vi.fn().mockImplementation(async (context: AuditContext) => {
        sawAiService.push(context.aiService !== undefined);
        for (let call = 0; call < callCount; call += 1) {
          await context.aiService?.generate('prompt');
        }
        return makeAspectResult(id, context.aiService === undefined ? 50 : 90);
      }),
    };
  }

  it('reports tokens and estimated cost per aspect', async () => {
    const runner = new AuditRunner();
    runner.registerAspect(makeSpendingAiAspect('architecture', 'required', 2), 'architecture');
    runner.registerAspect(makeAspect('static', 80), 'quality');

    const result = await runner.run({
      ...makeContext({ concurrency: 1 }),
      aiService: makeAiService(),
    });

    expect(result.aiUsage?.aspects).toEqual([
      expect.objectContaining({ aspectId: 'architecture', callCount: 2, inputTokens: 200_000 }),
    ]);
    expect(result.aiUsage?.total.estimatedCostUsd).toBeCloseTo(1.2);
    expect(result.aiUsage?.budget).toBeUndefined();
  });

  /** Answers like a provider with a prompt cache: a shared context seen before is a cache read. */
  function makeCachingAiService(): AiService & { readonly sharedContexts: Array<unknown> } {
    const cached = new Set<string>();
    const sharedContexts: Array<unknown> = [];
    return {
      sharedContexts,
      generate: vi.fn().mockResolvedValue('{}'),
      generateWithUsage: vi
        .fn()
        .mockImplementation(
          async (_prompt: string, _system?: string, options?: AiGenerationOptions) => {
            const sharedContext = options?.sharedContext;
            sharedContexts.push(sharedContext);
            const isHit = sharedContext !== undefined && cached.has(sharedContext);
            if (sharedContext !== undefined) cached.add(sharedContext);
            return {
              text: '{}',
              usage: {
                model: 'claude-opus-5-5',
                inputTokens: 100,
                outputTokens: 10,
                cacheReadInputTokens: isHit ? 2000 : 0,
                cacheWriteInputTokens: isHit || sharedContext === undefined ? 0 : 2000,
              },
            };
          },
        ),
      setModel: vi.fn(),
      setEffort: vi.fn(),
      getAvailableModels: vi.fn().mockResolvedValue([]),
    };
  }

  it('sends every AI aspect the same project context, so a later aspect reads it from the cache', async () => {
    const runner = new AuditRunner();
    runner.registerAspect(makeSpendingAiAspect('architecture', 'required'), 'architecture');
    runner.registerAspect(makeSpendingAiAspect('naming', 'required'), 'quality');
    const aiService = makeCachingAiService();

    const result = await runner.run({
      ...makeContext({ concurrency: 1 }, ['src/index.ts', 'README.md']),
      aiService,
    });

    expect(aiService.sharedContexts).toHaveLength(2);
    expect(aiService.sharedContexts[0]).toContain('Files: 2');
    expect(aiService.sharedContexts[1]).toBe(aiService.sharedContexts[0]);
    expect(result.aiUsage?.aspects).toEqual([
      expect.objectContaining({ aspectId: 'architecture', cacheWriteInputTokens: 2000 }),
      expect.objectContaining({ aspectId: 'naming', cacheReadInputTokens: 2000 }),
    ]);
  });

  it('sends no shared project context when the config turns it off', async () => {
    const runner = new AuditRunner();
    runner.registerAspect(makeSpendingAiAspect('architecture', 'required'), 'architecture');
    const aiService = makeCachingAiService();

    await runner.run({
      ...makeContext({ concurrency: 1, aiCost: { shouldShareProjectContext: false } }),
      aiService,
    });

    expect(aiService.sharedContexts).toEqual([undefined]);
  });

  it('has no AI usage report without an AI service', async () => {
    const runner = new AuditRunner();
    runner.registerAspect(makeAspect('static', 80), 'quality');

    const result = await runner.run(makeContext());

    expect(result.aiUsage).toBeUndefined();
  });

  it('runs optional-AI aspects without AI and skips required-AI aspects once the budget is used up', async () => {
    const runner = new AuditRunner();
    const spender = makeSpendingAiAspect('spender', 'required', 2);
    const optional = makeSpendingAiAspect('optional', 'optional');
    const required = makeSpendingAiAspect('required', 'required');
    runner.registerAspect(spender, 'architecture');
    runner.registerAspect(optional, 'quality');
    runner.registerAspect(required, 'quality');
    runner.registerAspect(makeAspect('static', 80), 'quality');

    const result = await runner.run({
      ...makeContext({ concurrency: 1, aiCost: { budgetUsd: 1 } }),
      aiService: makeAiService(),
    });

    expect(optional.sawAiService).toEqual([false]);
    expect(required.run).not.toHaveBeenCalled();
    expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual([
      'spender',
      'optional',
      'static',
    ]);
    expect(result.skippedAspects).toEqual([
      {
        aspectId: 'required',
        aspectName: 'required',
        reason: 'AI budget of $1.00 was used up before this aspect ran',
      },
    ]);
    expect(result.aiUsage?.budget).toMatchObject({ limitUsd: 1, isExhausted: true });
    expect(
      result.aiUsage?.aspects
        .filter((aspect) => aspect.isLimitedByBudget)
        .map((aspect) => aspect.aspectId),
    ).toEqual(['optional', 'required']);
  });

  it('does not cache a result the AI budget limited', async () => {
    const runner = new AuditRunner();
    runner.registerAspect(makeSpendingAiAspect('spender', 'required', 2), 'architecture');
    const optional = makeSpendingAiAspect('optional', 'optional');
    runner.registerAspect(optional, 'quality');
    const cache = await ResultCache.load('/nonexistent/cache.json');
    const context = {
      ...makeContext({ concurrency: 1, aiCost: { budgetUsd: 1 } }),
      aiService: makeAiService(),
    };

    await runner.run(context, { cache });
    await runner.run({ ...context, config: { concurrency: 1 } }, { cache });

    // The second run has no budget: the limited result was not cached, so it runs again with AI.
    expect(optional.sawAiService).toEqual([false, true]);
  });
});

describe('mergeSkippedAspects', () => {
  const skipped = (id: string): { aspectId: AspectId; aspectName: string; reason: string } => ({
    aspectId: makeAspectId(id),
    aspectName: id,
    reason: 'reason',
  });

  it('combines aspects skipped before and during the run, and leaves the field out when empty', () => {
    expect(mergeSkippedAspects(undefined, [])).toEqual({});
    expect(mergeSkippedAspects([skipped('run')], [skipped('docker')])).toEqual({
      skippedAspects: [skipped('docker'), skipped('run')],
    });
  });
});

describe('AuditRunner large repositories', () => {
  const files = [
    'package.json',
    ...Array.from({ length: 30 }, (_, position) => `src/file${position.toString()}.ts`),
  ];
  const largeRepository = { fileThreshold: 20, sampleSize: 10 };

  it('runs an aspect that can be sampled on a sample, and records it on the result', async () => {
    const runner = new AuditRunner();
    const sampledAspect: AuditAspect = { ...makeAspect('sampled', 80), canBeSampled: true };
    const fullAspect = makeAspect('full', 80);
    runner.registerAspect(sampledAspect, 'quality');
    runner.registerAspect(fullAspect, 'quality');

    const result = await runner.run(makeContext({ largeRepository }, files));

    const sampledFiles = (sampledAspect.run as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as
      AuditContext | undefined;
    const fullFiles = (fullAspect.run as ReturnType<typeof vi.fn>).mock.calls[0]?.[0] as
      AuditContext | undefined;
    expect(sampledFiles?.files).toHaveLength(11);
    expect(sampledFiles?.files).toContain('package.json');
    expect(fullFiles?.files).toHaveLength(31);
    expect(result.aspects.find((aspect) => aspect.aspectId === 'sampled')?.sampling).toEqual({
      analysedFileCount: 10,
      totalFileCount: 30,
    });
    expect(result.aspects.find((aspect) => aspect.aspectId === 'full')?.sampling).toBeUndefined();
    // The report lists every file, not only the sample.
    expect(result.filesScanned).toHaveLength(31);
  });

  it('does not sample a project below the threshold, or in PR mode', async () => {
    const runner = new AuditRunner();
    const aspect: AuditAspect = { ...makeAspect('sampled', 80), canBeSampled: true };
    runner.registerAspect(aspect, 'quality');

    const small = await runner.run(makeContext({ largeRepository: { fileThreshold: 100 } }, files));
    const pullRequest = await runner.run({
      ...makeContext({ largeRepository }, files),
      isPullRequestMode: true,
    });

    expect(small.aspects[0]?.sampling).toBeUndefined();
    expect(pullRequest.aspects[0]?.sampling).toBeUndefined();
  });

  it('skips aspects once the process uses more memory than maxMemoryMb', async () => {
    const runner = new AuditRunner();
    const aspect = makeAspect('quality-1', 80);
    runner.registerAspect(aspect, 'quality');

    const result = await runner.run(makeContext({ largeRepository: { maxMemoryMb: 1 } }));

    expect(aspect.run).not.toHaveBeenCalled();
    expect(result.skippedAspects).toEqual([
      expect.objectContaining({
        aspectId: 'quality-1',
        reason: expect.stringMatching(/^memory limit reached .*limit 1 MB\)$/) as unknown,
      }),
    ]);
  });
});
