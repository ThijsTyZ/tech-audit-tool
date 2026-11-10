import { availableParallelism } from 'node:os';
import path from 'node:path';

import {
  type AuditAspect,
  type AuditConfig,
  type AuditResult,
  type AspectResult,
  type AuditContext,
  type AuditCategory,
  type AspectId,
  type AspectTiming,
} from '../types';
import { cachedAspectTiming, startAspectProfile } from './AspectProfiler';
import { applyDiffAwareness } from './DiffAwareness';
import { computeProductionReadiness } from './ProductionReadinessCalculator';
import { computeQualityDebt } from './QualityDebt';
import { runWithSharedParseCache } from '../utils/astParser';
import { computeConfigHash, computeFileSetHash, type ResultCache } from '../utils/resultCache';

interface CacheContext {
  readonly cache: ResultCache;
  readonly fileSetHash: string;
  readonly configHash: string;
}

export interface AuditRunnerOptions {
  /**
   * Result cache to consult/populate. Ignored in PR mode, where the changed-file
   * set and diff context vary run to run in ways a whole-project file hash can't
   * capture.
   *
   * @internal
   */
  readonly cache?: ResultCache;
  /**
   * Record each aspect's wall-clock time, AI time and peak heap growth in
   * `AuditResult.aspectTimings` (`--profile-timings`).
   */
  readonly shouldProfileTimings?: boolean;
}

export interface RegisterAspectOptions {
  /**
   * The aspect runs its tool in a Docker container. Containers are heavy, so these aspects
   * get a lower concurrency limit of their own.
   */
  readonly isDockerRequired?: boolean | undefined;
}

/**
 * What an aspect mostly waits on. Docker and AI aspects are rate-limited apart from the
 * overall concurrency: containers are heavy on memory, and AI providers rate-limit calls.
 */
type ResourceClass = 'ai' | 'default' | 'docker';

/** Per-aspect timings collected during one run, indexed like the registered aspects. */
type TimingSlots = Array<AspectTiming | undefined>;

class AspectTimeoutError extends Error {
  public constructor(aspectName: string, timeoutSeconds: number) {
    super(`Aspect '${aspectName}' timed out after ${timeoutSeconds.toString()}s`);
    this.name = 'AspectTimeoutError';
  }
}

export const defaultCategoryWeights: Readonly<Record<AuditCategory, number>> = {
  architecture: 1,
  devops: 1,
  eslint: 1,
  privacy: 2,
  process: 1,
  quality: 1,
  security: 2,
  typescript: 1,
  vibecheck: 1.5,
};

/** Fewest and most aspects that run at once by default, whatever the CPU count. */
const minimumDefaultConcurrency = 2;
const maximumDefaultConcurrency = 16;
/** Most Docker-based and AI aspects that run at once, within the overall concurrency. */
const resourceClassLimits: Readonly<Record<Exclude<ResourceClass, 'default'>, number>> = {
  ai: 4,
  docker: 3,
};

/** The concurrency used when the config does not set one: one aspect per CPU, bounded. */
export function defaultAspectConcurrency(): number {
  return Math.min(
    Math.max(availableParallelism(), minimumDefaultConcurrency),
    maximumDefaultConcurrency,
  );
}

const defaultAspectTimeoutMs = 180_000;
const defaultAiAspectTimeoutMs = 300_000;

export class AuditRunner {
  private readonly aspects: Array<AuditAspect> = [];
  private readonly aspectCategories = new Map<AspectId, AuditCategory>();
  private readonly dockerAspects = new Set<AuditAspect>();

  public registerAspect(
    aspect: AuditAspect,
    category?: AuditCategory,
    options?: RegisterAspectOptions,
  ): void {
    this.aspects.push(aspect);
    if (category !== undefined) {
      this.aspectCategories.set(aspect.id, category);
    }
    if (options?.isDockerRequired === true) {
      this.dockerAspects.add(aspect);
    }
  }

  public async run(context: AuditContext, options?: AuditRunnerOptions): Promise<AuditResult> {
    const total = this.aspects.length;
    const concurrency = context.config.concurrency ?? defaultAspectConcurrency();
    const regularTimeoutS = (
      (context.config.aspectTimeoutMs ?? defaultAspectTimeoutMs) / 1000
    ).toString();
    const aiTimeoutS = (
      (context.config.aiAspectTimeoutMs ?? defaultAiAspectTimeoutMs) / 1000
    ).toString();
    const hasPerAspectOverrides =
      context.config.aspectTimeouts !== undefined &&
      Object.keys(context.config.aspectTimeouts).length > 0;
    const perAspectNote = hasPerAspectOverrides ? ', per-aspect overrides active' : '';

    console.log(
      `Starting audit with ${total.toString()} aspects (concurrency: ${concurrency.toString()}, timeout: ${regularTimeoutS}s, AI timeout: ${aiTimeoutS}s${perAspectNote})...`,
    );

    const cacheContext = await this.resolveCacheContext(context, options?.cache);
    const timingSlots: TimingSlots | undefined =
      options?.shouldProfileTimings === true
        ? Array.from<AspectTiming | undefined>({ length: total })
        : undefined;
    // Aspects that parse the same files share one AST per file for the length of the run.
    const { result: rawResults } = await runWithSharedParseCache(() =>
      this.runAspectsParallel(context, concurrency, cacheContext, timingSlots),
    );
    // The security score cap must see original severities: diff-aware demotion is a
    // PR-mode reporting concern and must not let a critical security issue escape the
    // cap just because it sits outside the diff.
    let overallScore = this.computeWeightedScore(rawResults, context);
    overallScore = this.applySecurityScoreCap(overallScore, rawResults, context);

    let results = rawResults;
    let qualityDebt: AuditResult['qualityDebt'];
    if (context.isPullRequestMode) {
      // Weigh issues on code this PR actually changed heavier than issues on
      // untouched code, after scoring so pre-existing criticals still cap the score.
      results = await applyDiffAwareness(results, context);
      // Budget-based gating only makes sense against what the PR itself
      // introduced, so debt is computed from the diff-aware results.
      qualityDebt = computeQualityDebt(results, this.aspectCategories);
    }

    let projectName = 'Unknown Project';
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as { name?: string };
      if (packageJson.name) {
        projectName = packageJson.name;
      }
    } catch {
      // Ignore error if package.json doesn't exist or is invalid
    }

    const now = new Date();
    const offset = now.getTimezoneOffset() * 60_000;
    const localIsoTime = new Date(now.getTime() - offset).toISOString().slice(0, -1);

    const productionReadiness = computeProductionReadiness(results, this.aspectCategories);

    const filesScanned = await this.collectScannedFiles(context);

    return {
      projectName,
      timestamp: localIsoTime,
      aspects: results,
      overallScore,
      isPullRequestMode: context.isPullRequestMode,
      productionReadiness,
      filesScanned,
      ...(qualityDebt === undefined ? {} : { qualityDebt }),
      ...(timingSlots === undefined
        ? {}
        : {
            aspectTimings: timingSlots.filter(
              (timing): timing is AspectTiming => timing !== undefined,
            ),
          }),
    };
  }

  // In PR review mode, only the changed files are actually analyzed by the aspects,
  // so report those rather than the full project file list.
  // eslint-disable-next-line class-methods-use-this -- groups with run() for cohesion
  private async collectScannedFiles(context: AuditContext): Promise<ReadonlyArray<string>> {
    if (!context.isPullRequestMode) {
      return context.files.toSorted((a, b) => a.localeCompare(b));
    }

    const changedFiles = await context.getChangedFiles();
    return changedFiles
      .map((file) => (path.isAbsolute(file) ? path.relative(context.projectRoot, file) : file))
      .toSorted((a, b) => a.localeCompare(b));
  }

  /** Non-PR-mode only: the changed-file set and diff context vary run to run in PR mode. */
  private async resolveCacheContext(
    context: AuditContext,
    cache: ResultCache | undefined,
  ): Promise<CacheContext | undefined> {
    if (cache === undefined || context.isPullRequestMode) {
      return undefined;
    }

    const fileSetHash = await computeFileSetHash(context, context.files);
    const configHash = computeConfigHash(context.config);
    return { cache, fileSetHash, configHash };
  }

  private async runAspectsParallel(
    context: AuditContext,
    concurrency: number,
    cacheContext: CacheContext | undefined,
    timingSlots: TimingSlots | undefined,
  ): Promise<ReadonlyArray<AspectResult>> {
    const total = this.aspects.length;
    if (total === 0) {
      return [];
    }

    const resultSlots = Array.from<AspectResult | undefined>({ length: total });
    const pendingIndexes = Array.from({ length: total }, (_, index) => index);
    const runningCounts = new Map<ResourceClass, number>();
    let notifySlotFreed: Array<() => void> = [];

    const hasCapacity = (resourceClass: ResourceClass): boolean =>
      resourceClass === 'default' ||
      (runningCounts.get(resourceClass) ?? 0) < resourceClassLimits[resourceClass];

    const waitForFreedSlot = (): Promise<void> =>
      new Promise((resolve) => {
        notifySlotFreed.push(resolve);
      });

    // A worker picks the first pending aspect with a free slot in its resource class:
    // aspects queued for Docker or AI never block the rest of the queue.
    const runWorker = async (): Promise<void> => {
      while (pendingIndexes.length > 0) {
        const pendingPosition = pendingIndexes.findIndex((index) =>
          hasCapacity(this.resourceClassOf(this.aspects[index], context)),
        );
        if (pendingPosition === -1) {
          // Every pending aspect waits on a full class, so one of its aspects is running
          // and will free a slot.
          await waitForFreedSlot();
          continue;
        }

        const [index] = pendingIndexes.splice(pendingPosition, 1);
        const aspect = index === undefined ? undefined : this.aspects[index];
        if (index === undefined || aspect === undefined) continue;

        const resourceClass = this.resourceClassOf(aspect, context);
        runningCounts.set(resourceClass, (runningCounts.get(resourceClass) ?? 0) + 1);
        try {
          resultSlots[index] = await this.runSingleAspect(
            aspect,
            context,
            index,
            total,
            cacheContext,
            timingSlots,
          );
        } finally {
          runningCounts.set(resourceClass, (runningCounts.get(resourceClass) ?? 1) - 1);
          const waiting = notifySlotFreed;
          notifySlotFreed = [];
          for (const notify of waiting) notify();
        }
      }
    };

    const workerCount = Math.max(1, Math.min(concurrency, total));
    const workers = Array.from({ length: workerCount }, () => runWorker());
    await Promise.all(workers);

    return resultSlots.filter((result): result is AspectResult => result !== undefined);
  }

  private async runSingleAspect(
    aspect: AuditAspect,
    context: AuditContext,
    index: number,
    total: number,
    cacheContext: CacheContext | undefined,
    timingSlots: TimingSlots | undefined,
  ): Promise<AspectResult> {
    const position = `${(index + 1).toString()}/${total.toString()}`;

    const isCacheable = aspect.isResultCacheable !== false;
    const cached = isCacheable
      ? cacheContext?.cache.get(aspect.id, cacheContext.fileSetHash, cacheContext.configHash)
      : undefined;
    if (cached !== undefined) {
      console.log(`Using cached result for aspect ${position}: ${aspect.name}`);
      if (timingSlots !== undefined) timingSlots[index] = cachedAspectTiming(aspect);
      return cached;
    }

    const timeoutMs = this.resolveTimeout(aspect, context.config);
    console.log(`Starting aspect ${position}: ${aspect.name}`);
    const profile = timingSlots === undefined ? undefined : startAspectProfile(context);

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new AspectTimeoutError(aspect.name, timeoutMs / 1000));
      }, timeoutMs);
      timeoutHandle.unref();
    });

    try {
      const result = await Promise.race([aspect.run(profile?.context ?? context), timeoutPromise]);
      console.log(
        `Completed aspect ${position}: ${aspect.name} (score: ${result.score.toString()})`,
      );
      if (isCacheable) {
        cacheContext?.cache.set(
          aspect.id,
          cacheContext.fileSetHash,
          cacheContext.configHash,
          result,
        );
      }
      return result;
    } catch (error: unknown) {
      const errorMessage = error instanceof Error ? error.message : String(error);
      const isTimeout = error instanceof AspectTimeoutError;

      if (isTimeout) {
        console.error(`Timeout running aspect ${position}: ${aspect.name}`);
      } else {
        console.error(`Error running aspect ${position}: ${aspect.name}:`, error);
      }

      return {
        aspectId: aspect.id,
        aspectName: aspect.name,
        score: 0,
        summary: isTimeout
          ? `Aspect timed out after ${(timeoutMs / 1000).toString()}s`
          : 'Error executing aspect',
        details: errorMessage,
        issues: [
          {
            severity: 'critical',
            message: isTimeout ? 'Aspect execution timed out' : 'Aspect execution failed',
            isExecutionFailure: true,
          },
        ],
      };
    } finally {
      clearTimeout(timeoutHandle);
      if (profile !== undefined && timingSlots !== undefined) {
        timingSlots[index] = profile.finish(aspect);
      }
    }
  }

  private resourceClassOf(aspect: AuditAspect | undefined, context: AuditContext): ResourceClass {
    if (aspect === undefined) return 'default';
    if (this.dockerAspects.has(aspect)) return 'docker';
    // An optional-AI aspect only waits on AI when an AI service is configured.
    const isAiUsed =
      aspect.aiMode === 'required' ||
      (aspect.aiMode === 'optional' && context.aiService !== undefined);
    return isAiUsed ? 'ai' : 'default';
  }

  private resolveTimeout(aspect: AuditAspect, config: AuditConfig): number {
    const perAspectTimeout = config.aspectTimeouts?.[aspect.id];
    if (perAspectTimeout !== undefined) {
      return perAspectTimeout;
    }

    if (aspect.aiMode === 'required' || aspect.aiMode === 'optional') {
      return config.aiAspectTimeoutMs ?? defaultAiAspectTimeoutMs;
    }

    return config.aspectTimeoutMs ?? defaultAspectTimeoutMs;
  }

  private computeWeightedScore(
    results: ReadonlyArray<AspectResult>,
    context: AuditContext,
  ): number {
    if (results.length === 0) {
      return 0;
    }

    const configWeights = context.config.weights;
    const aspectWeights = context.config.aspectWeights;

    let totalWeightedScore = 0;
    let totalWeight = 0;

    for (const result of results) {
      const weight = this.getEffectiveWeight(result.aspectId, configWeights, aspectWeights);
      totalWeightedScore += result.score * weight;
      totalWeight += weight;
    }

    return totalWeight > 0 ? Math.round(totalWeightedScore / totalWeight) : 0;
  }

  private applySecurityScoreCap(
    score: number,
    results: ReadonlyArray<AspectResult>,
    context: AuditContext,
  ): number {
    const cap = context.config.securityScoreCap;
    if (cap === undefined) {
      return score;
    }

    if (!Number.isFinite(cap) || cap < 0 || cap > 100) {
      console.warn(
        `Warning: Invalid securityScoreCap value "${String(cap)}". ` +
          'Expected a finite number between 0 and 100. Ignoring cap.',
      );
      return score;
    }

    const hasCriticalSecurityIssues = results.some((result) => {
      const category = this.aspectCategories.get(result.aspectId);
      if (category !== 'security') return false;
      return result.issues.some((issue) => issue.severity === 'critical');
    });

    if (hasCriticalSecurityIssues && score > cap) {
      return cap;
    }

    return score;
  }

  private getEffectiveWeight(
    aspectId: AspectId,
    configWeights: AuditContext['config']['weights'],
    aspectWeights: AuditContext['config']['aspectWeights'],
  ): number {
    const aspectWeight = aspectWeights?.[aspectId];
    if (aspectWeight !== undefined) {
      return aspectWeight;
    }

    const category = this.aspectCategories.get(aspectId);
    if (category !== undefined) {
      const configCategoryWeight = configWeights?.[category];
      if (configCategoryWeight !== undefined) {
        return configCategoryWeight;
      }
      return defaultCategoryWeights[category];
    }

    return 1;
  }
}
