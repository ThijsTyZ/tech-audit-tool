import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { cachedAspectTiming, startAspectProfile } from './AspectProfiler';
import { type AiService } from '../services/AiService';
import { type AspectId, type AuditContext } from '../types';

const aspect = { id: 'quality-1' as AspectId, name: 'Quality One' };

function makeAiService(callDurationMs: number): AiService {
  return {
    generate: vi.fn(
      () =>
        new Promise<string>((resolve) => {
          setTimeout(() => {
            resolve('response');
          }, callDurationMs);
        }),
    ),
    setModel: vi.fn(),
    setEffort: vi.fn(),
    getAvailableModels: vi.fn(() => Promise.resolve(['model'])),
  };
}

class FakeContext {
  public readonly projectRoot = '/test';
  public readonly files: ReadonlyArray<string> = [];
  public readonly config = {};
  public readonly isPullRequestMode = false;
  public readCount = 0;

  public constructor(public readonly aiService?: AiService) {}

  public readFile(): Promise<string> {
    this.readCount += 1;
    return Promise.resolve(`read ${String(this.readCount)}`);
  }
}

function makeContext(aiService?: AiService): FakeContext & AuditContext {
  return new FakeContext(aiService) as FakeContext & AuditContext;
}

describe('startAspectProfile', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('measures the wall-clock time of the run', async () => {
    const profile = startAspectProfile(makeContext());

    await vi.advanceTimersByTimeAsync(1500);
    const timing = profile.finish(aspect);

    expect(timing).toMatchObject({
      aspectId: 'quality-1',
      aspectName: 'Quality One',
      aiDurationMs: 0,
      isCached: false,
    });
    expect(timing.durationMs).toBeGreaterThanOrEqual(1500);
  });

  it('counts overlapping AI calls once', async () => {
    const aiService = makeAiService(1000);
    const profile = startAspectProfile(makeContext(aiService));

    const calls = Promise.all([
      profile.context.aiService?.generate('first'),
      profile.context.aiService?.generate('second', 'system'),
    ]);
    await vi.advanceTimersByTimeAsync(1000);
    await calls;
    await vi.advanceTimersByTimeAsync(500);
    const timing = profile.finish(aspect);

    expect(aiService.generate).toHaveBeenCalledWith('second', 'system');
    expect(timing.aiDurationMs).toBe(1000);
    expect(timing.durationMs).toBeGreaterThanOrEqual(1500);
  });

  it('adds up AI calls that do not overlap', async () => {
    const profile = startAspectProfile(makeContext(makeAiService(400)));

    for (let call = 0; call < 2; call++) {
      const response = profile.context.aiService?.generate('prompt');
      await vi.advanceTimersByTimeAsync(400);
      await response;
    }

    expect(profile.finish(aspect).aiDurationMs).toBe(800);
  });

  it('still counts an AI call that fails', async () => {
    const aiService = makeAiService(0);
    vi.mocked(aiService.generate).mockImplementation(
      () =>
        new Promise<string>((_, reject) => {
          setTimeout(() => {
            reject(new Error('AI service unavailable'));
          }, 300);
        }),
    );
    const profile = startAspectProfile(makeContext(aiService));

    const response = profile.context.aiService?.generate('prompt');
    const assertion = expect(response).rejects.toThrow('AI service unavailable');
    await vi.advanceTimersByTimeAsync(300);
    await assertion;

    expect(profile.finish(aspect).aiDurationMs).toBe(300);
  });

  it('counts an AI call still in flight up to the finish, and nothing after it', async () => {
    const profile = startAspectProfile(makeContext(makeAiService(5000)));

    const response = profile.context.aiService?.generate('prompt');
    await vi.advanceTimersByTimeAsync(2000);
    const timing = profile.finish(aspect);
    await vi.advanceTimersByTimeAsync(3000);
    await response;

    expect(timing.aiDurationMs).toBe(2000);
    expect(profile.finish(aspect).aiDurationMs).toBe(2000);
  });

  it('forwards and times generateWithUsage when the service has it', async () => {
    const generation = { text: 'answer', usage: { model: 'm', inputTokens: 1, outputTokens: 2 } };
    const aiService: AiService = {
      ...makeAiService(0),
      generateWithUsage: vi.fn(
        () =>
          new Promise<typeof generation>((resolve) => {
            setTimeout(() => {
              resolve(generation);
            }, 3000);
          }),
      ),
    };
    const profile = startAspectProfile(makeContext(aiService));

    const response = profile.context.aiService?.generateWithUsage?.('prompt', 'system');
    await vi.advanceTimersByTimeAsync(3000);

    await expect(response).resolves.toEqual(generation);
    expect(aiService.generateWithUsage).toHaveBeenCalledWith('prompt', 'system', undefined);
    expect(profile.finish(aspect).aiDurationMs).toBe(3000);
  });

  it('offers no generateWithUsage when the service has none', () => {
    const timedService = startAspectProfile(makeContext(makeAiService(0))).context.aiService;

    expect(timedService?.generateWithUsage).toBeUndefined();
  });

  it('forwards the other AI service methods', async () => {
    const aiService = makeAiService(0);
    const timedService = startAspectProfile(makeContext(aiService)).context.aiService;

    timedService?.setModel('model-b');
    timedService?.setEffort('high');

    expect(aiService.setModel).toHaveBeenCalledWith('model-b');
    expect(aiService.setEffort).toHaveBeenCalledWith('high');
    await expect(timedService?.getAvailableModels()).resolves.toEqual(['model']);
  });

  it('keeps the shared context and its state behind the timed AI service', async () => {
    const context = makeContext(makeAiService(0));
    const profiledContext = startAspectProfile(context).context;

    await expect(profiledContext.readFile('a.ts')).resolves.toBe('read 1');

    expect(profiledContext.aiService).not.toBe(context.aiService);
    expect(profiledContext.projectRoot).toBe('/test');
    expect(context.readCount).toBe(1);
  });

  it('passes the context through when there is no AI service', () => {
    const context = makeContext();

    expect(startAspectProfile(context).context).toBe(context);
  });

  it('reports the peak heap growth, never a negative number', () => {
    const memoryUsage = vi.spyOn(process, 'memoryUsage');
    const heapUsedSamples = [100, 400, 250];
    memoryUsage.mockImplementation(
      () => ({ heapUsed: heapUsedSamples.shift() ?? 250 }) as NodeJS.MemoryUsage,
    );
    const profile = startAspectProfile(makeContext());

    vi.advanceTimersByTime(25);
    const timing = profile.finish(aspect);

    expect(timing.peakHeapDeltaBytes).toBe(300);
    memoryUsage.mockRestore();
  });
});

describe('cachedAspectTiming', () => {
  it('marks the aspect as cached without numbers', () => {
    expect(cachedAspectTiming(aspect)).toEqual({
      aspectId: 'quality-1',
      aspectName: 'Quality One',
      durationMs: 0,
      aiDurationMs: 0,
      peakHeapDeltaBytes: 0,
      isCached: true,
    });
  });
});
