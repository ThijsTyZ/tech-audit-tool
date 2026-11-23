import { type AiGeneration, type AiGenerationOptions, type AiService } from '../services/AiService';
import { type AspectTiming, type AuditAspect, type AuditContext } from '../types';

/** How often the heap is sampled while an aspect runs, to catch its peak. */
const heapSampleIntervalMs = 25;

export interface AspectProfile {
  /** The context to run the aspect with: the same context, with its AI calls timed. */
  readonly context: AuditContext;
  /** Stops measuring and returns the aspect's timing. */
  readonly finish: (aspect: Pick<AuditAspect, 'id' | 'name'>) => AspectTiming;
}

interface TimedAiService {
  readonly service: AiService;
  /**
   * Stops tracking and returns the busy time so far, including a call still in flight: an
   * aspect that timed out while waiting on AI must not report its wait as zero.
   */
  readonly stop: () => number;
}

/**
 * Wraps an AI service so the time with at least one call in flight is tracked. Overlapping
 * calls count once, so the AI time never exceeds the aspect's wall-clock time.
 */
function createTimedAiService(aiService: AiService): TimedAiService {
  let activeCallCount = 0;
  let busySince = 0;
  let busyDurationMs = 0;
  let isStopped = false;

  const timed = async <T>(call: () => Promise<T>): Promise<T> => {
    if (activeCallCount === 0) busySince = performance.now();
    activeCallCount += 1;
    try {
      return await call();
    } finally {
      activeCallCount -= 1;
      if (activeCallCount === 0 && !isStopped) busyDurationMs += performance.now() - busySince;
    }
  };

  // Bound once: the wrapper offers `generateWithUsage` exactly when the wrapped service does.
  const generateWithUsage = aiService.generateWithUsage?.bind(aiService);

  const service: AiService = {
    generate(prompt, systemPrompt): Promise<string> {
      return timed(() => aiService.generate(prompt, systemPrompt));
    },
    ...(generateWithUsage === undefined
      ? {}
      : {
          generateWithUsage(
            prompt: string,
            systemPrompt?: string,
            options?: AiGenerationOptions,
          ): Promise<AiGeneration> {
            return timed(() => generateWithUsage(prompt, systemPrompt, options));
          },
        }),
    setModel(model): void {
      aiService.setModel(model);
    },
    setEffort(effort): void {
      aiService.setEffort(effort);
    },
    getAvailableModels(): Promise<ReadonlyArray<string>> {
      return aiService.getAvailableModels();
    },
  };

  return {
    service,
    stop(): number {
      if (!isStopped && activeCallCount > 0) busyDurationMs += performance.now() - busySince;
      isStopped = true;
      return busyDurationMs;
    },
  };
}

/**
 * A view of the context with a different AI service, or none. A proxy rather than a copy, so
 * the context's methods, getters and caches keep working on the shared instance.
 */
export function withAiService(
  context: AuditContext,
  aiService: AiService | undefined,
): AuditContext {
  return new Proxy(context, {
    get(target, property): unknown {
      if (property === 'aiService') return aiService;
      return Reflect.get(target, property, target) as unknown;
    },
  });
}

/** Starts measuring one aspect run: wall-clock time, AI time and peak heap growth. */
export function startAspectProfile(context: AuditContext): AspectProfile {
  const startTime = performance.now();
  const startHeapBytes = process.memoryUsage().heapUsed;
  let peakHeapBytes = startHeapBytes;

  const sampleHeap = (): void => {
    peakHeapBytes = Math.max(peakHeapBytes, process.memoryUsage().heapUsed);
  };
  const sampler = setInterval(sampleHeap, heapSampleIntervalMs);
  sampler.unref();

  const timedAiService =
    context.aiService === undefined ? undefined : createTimedAiService(context.aiService);

  return {
    context:
      timedAiService === undefined ? context : withAiService(context, timedAiService.service),
    finish(aspect): AspectTiming {
      clearInterval(sampler);
      sampleHeap();
      const aiDurationMs = timedAiService?.stop() ?? 0;
      return {
        aspectId: aspect.id,
        aspectName: aspect.name,
        durationMs: Math.round(performance.now() - startTime),
        aiDurationMs: Math.round(aiDurationMs),
        peakHeapDeltaBytes: peakHeapBytes - startHeapBytes,
        isCached: false,
      };
    },
  };
}

/** Timing for an aspect whose result came from the cache: it did not run. */
export function cachedAspectTiming(aspect: Pick<AuditAspect, 'id' | 'name'>): AspectTiming {
  return {
    aspectId: aspect.id,
    aspectName: aspect.name,
    durationMs: 0,
    aiDurationMs: 0,
    peakHeapDeltaBytes: 0,
    isCached: true,
  };
}
