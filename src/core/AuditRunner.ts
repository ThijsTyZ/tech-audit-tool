import { availableParallelism } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import {
  type AspectCacheInput,
  type AuditAspect,
  type AuditConfig,
  type AuditResult,
  type AspectResult,
  type AuditContext,
  type AuditCategory,
  type AspectId,
  type AspectTiming,
  type CachedAspect,
  type FailedAspect,
  type SkippedAspect,
  type TypeSafetyCounts,
} from '../types';
import { type AiConsensusOptions, applyAiConsensus, isDisputedByConsensus } from './AiConsensus';
import { withSharedProjectContext } from './aiProjectContext';
import { AiUsageTracker, formatUsd } from './AiUsageTracker';
import { cachedAspectTiming, startAspectProfile, withAiService } from './AspectProfiler';
import { AspectSkippedError } from './AspectSkippedError';
import { applyDiffAwareness } from './DiffAwareness';
import {
  memoryLimitReason,
  samplingPlanFor,
  withSampledFiles,
  withSampling,
} from './LargeRepository';
import { computeProductionReadiness } from './ProductionReadinessCalculator';
import { computeQualityDebt } from './QualityDebt';
import { aiPromptVersionOf } from '../prompts/promptVersions';
import { isNonRetryableAiFailure } from '../services/AiService';
import { isCoverageIncomplete } from '../utils/aiStructuredResponse';
import { runWithSharedParseCache } from '../utils/astParser';
import { findLockfile } from '../utils/lockfiles';
import { compilerConfigFingerprint } from '../utils/projectGraph';
import {
  computeConfigHash,
  computeFileSetHash,
  computeInputsHash,
  formatCacheAge,
  type ResultCache,
  type ResultCacheKey,
} from '../utils/resultCache';
import { countTypeSafetyDeltaInDiff, createProjectDiffFileFilter } from '../utils/typeSafetyCounts';

interface CacheContext {
  readonly cache: ResultCache;
  readonly fileSetHash: string;
  readonly configHash: string;
  /** Resolves an extra cache input (git `HEAD`, AI model, lockfile) once per run. */
  readonly resolveInput: (input: AspectCacheInput) => Promise<string>;
  /** Cache hits of this run, by aspect index, for `AuditResult.cachedAspects`. */
  readonly hitSlots: Array<CachedAspect | undefined>;
}

/** Stands in for a cache input that has no value, e.g. `HEAD` outside a git repository. */
const absentCacheInput = 'none';
const typeSafetyAspectIds = new Set<string>(['typescript-types', 'typescript-casting']);

async function resolveGitHead(context: AuditContext): Promise<string> {
  const { stdout, exitCode } = await context.runCommand('git', ['rev-parse', 'HEAD']);
  const head = stdout.trim();
  return exitCode === 0 && head !== '' ? head : absentCacheInput;
}

/** The content of the lockfile the project resolves, including a monorepo-root one. */
async function resolveLockfileContent(context: AuditContext): Promise<string> {
  const lockfile = await findLockfile(context);
  return lockfile === undefined ? absentCacheInput : `${lockfile.fileName}\0${lockfile.content}`;
}

function describeAiConfiguration(context: AuditContext): string {
  const { aiService } = context;
  if (aiService === undefined) return absentCacheInput;
  return aiService.describeConfiguration?.() ?? `custom:${aiService.constructor.name}`;
}

function resolveCacheInput(input: AspectCacheInput, context: AuditContext): Promise<string> {
  switch (input) {
    case 'git-head': {
      return resolveGitHead(context);
    }
    case 'lockfile': {
      return resolveLockfileContent(context);
    }
    case 'compiler-config': {
      return compilerConfigFingerprint(context);
    }
    default: {
      return Promise.resolve(describeAiConfiguration(context));
    }
  }
}

/**
 * PR mode only: the net change the diff makes to the type-safety counts of the audited
 * project's files, when one of the TypeScript type-safety aspects ran. An empty or unreadable
 * diff leaves it out: the context reports a git failure as an empty diff, so an empty diff
 * cannot be told apart from one that was never compared.
 */
async function computeTypeSafetyDelta(
  results: ReadonlyArray<AspectResult>,
  context: AuditContext,
): Promise<TypeSafetyCounts | undefined> {
  const hasTypeSafetyAspect = results.some((result) => typeSafetyAspectIds.has(result.aspectId));
  if (!context.isPullRequestMode || !hasTypeSafetyAspect) return undefined;
  let diffText: string;
  try {
    diffText = await context.getDiff();
  } catch {
    return undefined;
  }
  if (diffText.trim() === '') return undefined;
  return countTypeSafetyDeltaInDiff(diffText, createProjectDiffFileFilter(context));
}

/** The cache key of one aspect: the run-wide hashes plus the aspect's own extra inputs. */
async function cacheKeyFor(
  aspect: AuditAspect,
  cacheContext: CacheContext,
): Promise<ResultCacheKey> {
  const inputs = new Set<AspectCacheInput>(aspect.cacheInputs);
  // An AI aspect's result depends on the provider and model, whether it says so or not.
  if (aspect.aiMode !== undefined) inputs.add('ai-model');

  const values: Record<string, string> = {};
  for (const input of inputs) {
    values[input] = await cacheContext.resolveInput(input);
  }
  // A new prompt version gives a different AI result for the same files and model.
  const promptVersion = aiPromptVersionOf(aspect.id);
  if (promptVersion !== undefined) values['ai-prompt-version'] = promptVersion.toString();
  return {
    fileSetHash: cacheContext.fileSetHash,
    configHash: cacheContext.configHash,
    inputsHash: computeInputsHash(values),
  };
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
  /**
   * Multi-model consensus (`ai.consensus`): a second model verifies the qualifying findings of
   * AI aspects before they can fail the gate. Runs after the cache, so it is never cached.
   */
  readonly consensus?: AiConsensusOptions;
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

type SingleAspectOutcome =
  | {
      readonly result: AspectResult;
      /**
       * Set when the aspect timed out: settles once its abandoned work ends, or one more
       * timeout has passed, whichever comes first.
       */
      readonly abandonedRunEnd?: Promise<void>;
    }
  /** The aspect threw or timed out; `abandonedRunEnd` as above, set after a timeout. */
  | { readonly failed: FailedAspect; readonly abandonedRunEnd?: Promise<void> }
  /** The aspect did not run, e.g. it needs AI and the AI budget was used up. */
  | { readonly skipped: SkippedAspect };

type AspectRunOutcome =
  | { readonly result: AspectResult }
  | { readonly failed: FailedAspect; readonly abandonedRun?: Promise<AspectResult> }
  | { readonly skipped: SkippedAspect };

interface ParallelRunOutcome {
  readonly results: ReadonlyArray<AspectResult>;
  readonly skipped: ReadonlyArray<SkippedAspect>;
  readonly failed: ReadonlyArray<FailedAspect>;
}

/** Longest failure reason kept for the reports; an error message can be a whole stack dump. */
const maximumFailureReasonLength = 300;

/** The first line of an error message, capped, as the reason an aspect failed. */
function toFailureReason(errorMessage: string): string {
  const [firstLine = ''] = errorMessage.trim().split('\n');
  const reason = firstLine.trim();
  if (reason.length === 0) return 'Failed with an error';
  return reason.length > maximumFailureReasonLength
    ? `${reason.slice(0, maximumFailureReasonLength)}…`
    : reason;
}

/**
 * Settles when `operation` settles or `waitMs` has passed, whichever comes first. The wait is
 * tracked in `pendingWaits`, so the caller can abort it once nothing depends on it any more.
 */
async function settledOrElapsed(
  operation: Promise<unknown>,
  waitMs: number,
  pendingWaits: Set<AbortController>,
): Promise<void> {
  const controller = new AbortController();
  pendingWaits.add(controller);
  try {
    await Promise.race([
      operation.then(
        () => undefined,
        () => undefined,
      ),
      delay(waitMs, undefined, { signal: controller.signal }).catch(() => undefined),
    ]);
  } finally {
    controller.abort();
    pendingWaits.delete(controller);
  }
}

/** Per-aspect timings collected during one run, indexed like the registered aspects. */
type TimingSlots = Array<AspectTiming | undefined>;

class AspectTimeoutError extends Error {
  public constructor(aspectName: string, timeoutSeconds: number) {
    super(`Aspect '${aspectName}' timed out after ${timeoutSeconds.toString()}s`);
    this.name = 'AspectTimeoutError';
  }
}

/**
 * What is reported for an aspect that threw or timed out. Deliberately not a result with a
 * score of 0: the failure says nothing about the audited code, so it must not lower the
 * score, trip the security cap or end up in the score history.
 */
function toFailedAspect(aspect: AuditAspect, error: unknown, timeoutMs: number): FailedAspect {
  const isTimeout = error instanceof AspectTimeoutError;
  const errorMessage = error instanceof Error ? error.message : String(error);
  return {
    aspectId: aspect.id,
    aspectName: aspect.name,
    reason: isTimeout
      ? `Timed out after ${(timeoutMs / 1000).toString()}s`
      : toFailureReason(errorMessage),
    isTimeout,
  };
}

/**
 * Whether a thrown error is worth one more attempt: only for an aspect that is using an AI
 * service, and never after a timeout (the time is already spent).
 */
function isRetryableAiFailure(aspect: AuditAspect, context: AuditContext, error: unknown): boolean {
  if (error instanceof AspectTimeoutError || error instanceof AspectSkippedError) return false;
  // A batch the provider accepted may still run and be billed: don't send its prompts again.
  if (isNonRetryableAiFailure(error)) return false;
  return aspect.aiMode !== undefined && context.aiService !== undefined;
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
    // Counts AI tokens and cost per aspect, and enforces the AI budget.
    const aiUsageTracker =
      context.aiService === undefined ? undefined : new AiUsageTracker(context.config.aiCost);
    // Every AI aspect gets the same project overview first, so the provider can cache it.
    const aspectContext = withSharedProjectContext(context);
    // Aspects that parse the same files share one AST per file for the length of the run.
    const {
      result: { results: aspectResults, skipped: skippedAspects, failed: failedAspects },
    } = await runWithSharedParseCache(() =>
      this.runAspectsParallel(
        aspectContext,
        concurrency,
        cacheContext,
        timingSlots,
        aiUsageTracker,
      ),
    );
    const aiUsage = aiUsageTracker?.report();
    const cachedAspects =
      cacheContext?.hitSlots.filter((hit): hit is CachedAspect => hit !== undefined) ?? [];
    const consensus =
      options?.consensus === undefined
        ? undefined
        : await applyAiConsensus(
            aspectResults,
            new Set(
              aspectResults
                .map((result) => result.aspectId)
                .filter((aspectId) => aiPromptVersionOf(aspectId) !== undefined),
            ),
            {
              timeoutMs: context.config.aiAspectTimeoutMs ?? defaultAiAspectTimeoutMs,
              ...options.consensus,
            },
            (filePath) => context.readFile(filePath),
          );
    const rawResults = consensus?.results ?? aspectResults;
    const consensusSummary = consensus?.summary;
    const hasConsensusChecks =
      consensusSummary !== undefined &&
      consensusSummary.confirmed + consensusSummary.disputed + consensusSummary.unverified > 0;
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
    const typeSafetyDelta = await computeTypeSafetyDelta(results, context);
    const pullRequestDiffBase = await context.getPullRequestDiffBase?.();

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
      ...(pullRequestDiffBase === undefined ? {} : { pullRequestDiffBase }),
      productionReadiness,
      filesScanned,
      ...(qualityDebt === undefined ? {} : { qualityDebt }),
      ...(typeSafetyDelta === undefined ? {} : { typeSafetyDelta }),
      ...(skippedAspects.length === 0 ? {} : { skippedAspects }),
      ...(failedAspects.length === 0 ? {} : { failedAspects }),
      ...(cachedAspects.length === 0 ? {} : { cachedAspects }),
      ...(aiUsage === undefined ? {} : { aiUsage }),
      ...(hasConsensusChecks ? { aiConsensus: consensusSummary } : {}),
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
    const resolvedInputs = new Map<AspectCacheInput, Promise<string>>();
    const resolveInput = (input: AspectCacheInput): Promise<string> => {
      let value = resolvedInputs.get(input);
      if (value === undefined) {
        value = resolveCacheInput(input, context);
        resolvedInputs.set(input, value);
      }
      return value;
    };
    const hitSlots = Array.from<CachedAspect | undefined>({ length: this.aspects.length });
    return { cache, fileSetHash, configHash, resolveInput, hitSlots };
  }

  private async runAspectsParallel(
    context: AuditContext,
    concurrency: number,
    cacheContext: CacheContext | undefined,
    timingSlots: TimingSlots | undefined,
    aiUsageTracker: AiUsageTracker | undefined,
  ): Promise<ParallelRunOutcome> {
    const total = this.aspects.length;
    if (total === 0) {
      return { results: [], skipped: [], failed: [] };
    }

    const resultSlots = Array.from<AspectResult | undefined>({ length: total });
    const skippedSlots = Array.from<SkippedAspect | undefined>({ length: total });
    const failedSlots = Array.from<FailedAspect | undefined>({ length: total });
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

    const releaseSlot = (resourceClass: ResourceClass): void => {
      runningCounts.set(resourceClass, (runningCounts.get(resourceClass) ?? 1) - 1);
      const waiting = notifySlotFreed;
      notifySlotFreed = [];
      for (const notify of waiting) notify();
    };

    // Waits that keep the slot of a timed-out aspect taken until its abandoned work ends.
    const abandonedRunWaits = new Set<AbortController>();
    const pendingSlotReleases: Array<Promise<void>> = [];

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
        let abandonedRunEnd: Promise<void> | undefined;
        try {
          const outcome = await this.runSingleAspect(
            aspect,
            context,
            index,
            total,
            cacheContext,
            timingSlots,
            abandonedRunWaits,
            aiUsageTracker,
          );
          if ('skipped' in outcome) {
            skippedSlots[index] = outcome.skipped;
          } else if ('failed' in outcome) {
            failedSlots[index] = outcome.failed;
            ({ abandonedRunEnd } = outcome);
          } else {
            resultSlots[index] = outcome.result;
          }
        } finally {
          // A timed-out aspect cannot be cancelled and keeps running, so its slot stays taken
          // until that work ends (for at most one more timeout, so a hung aspect never stalls
          // the queue for good). The worker itself moves on right away.
          if (abandonedRunEnd === undefined) {
            releaseSlot(resourceClass);
          } else {
            pendingSlotReleases.push(
              abandonedRunEnd.then(() => {
                releaseSlot(resourceClass);
              }),
            );
          }
        }
      }
    };

    const workerCount = Math.max(1, Math.min(concurrency, total));
    const workers = Array.from({ length: workerCount }, () => runWorker());
    try {
      await Promise.all(workers);
    } finally {
      // Nothing waits for a slot any more: don't keep the process alive for abandoned runs.
      for (const wait of abandonedRunWaits) wait.abort();
      await Promise.all(pendingSlotReleases);
    }

    return {
      results: resultSlots.filter((result): result is AspectResult => result !== undefined),
      skipped: skippedSlots.filter((skipped): skipped is SkippedAspect => skipped !== undefined),
      failed: failedSlots.filter((failed): failed is FailedAspect => failed !== undefined),
    };
  }

  private async runSingleAspect(
    aspect: AuditAspect,
    context: AuditContext,
    index: number,
    total: number,
    cacheContext: CacheContext | undefined,
    timingSlots: TimingSlots | undefined,
    abandonedRunWaits: Set<AbortController>,
    aiUsageTracker: AiUsageTracker | undefined,
  ): Promise<SingleAspectOutcome> {
    const outcome = await this.runSingleAspectWithTimeout(
      aspect,
      context,
      index,
      total,
      cacheContext,
      timingSlots,
      aiUsageTracker,
    );
    if (!('failed' in outcome)) return outcome;
    if (outcome.abandonedRun === undefined) return { failed: outcome.failed };
    return {
      failed: outcome.failed,
      abandonedRunEnd: settledOrElapsed(
        outcome.abandonedRun,
        this.resolveTimeout(aspect, context.config),
        abandonedRunWaits,
      ),
    };
  }

  private async runSingleAspectWithTimeout(
    aspect: AuditAspect,
    context: AuditContext,
    index: number,
    total: number,
    cacheContext: CacheContext | undefined,
    timingSlots: TimingSlots | undefined,
    aiUsageTracker: AiUsageTracker | undefined,
  ): Promise<AspectRunOutcome> {
    const position = `${(index + 1).toString()}/${total.toString()}`;

    const isCacheable = aspect.isResultCacheable !== false;
    // A cache input that cannot be resolved (an unreadable lockfile) bypasses the cache for this
    // aspect, so the aspect's own error handling runs instead of the whole audit failing.
    const cacheKey =
      isCacheable && cacheContext !== undefined
        ? await cacheKeyFor(aspect, cacheContext).catch(() => undefined)
        : undefined;
    const cacheEntry =
      cacheKey === undefined
        ? undefined
        : cacheContext?.cache.get(aspect.id, cacheKey, aspect.cacheTtlMs);
    // An incomplete AI analysis is rerun so a recovered provider can complete it.
    const cached =
      cacheEntry !== undefined && isCoverageIncomplete(cacheEntry.result.aiCoverage)
        ? undefined
        : cacheEntry;
    if (cached !== undefined && cacheContext !== undefined) {
      const age = formatCacheAge(cached.cachedAtMs, Date.now());
      console.log(`Using cached result for aspect ${position}: ${aspect.name} (cached ${age} ago)`);
      if (timingSlots !== undefined) timingSlots[index] = cachedAspectTiming(aspect);
      cacheContext.hitSlots[index] = {
        aspectId: aspect.id,
        aspectName: aspect.name,
        cachedAt: new Date(cached.cachedAtMs).toISOString(),
      };
      return { result: cached.result };
    }

    const aiSetup = this.aspectContextFor(aspect, context, aiUsageTracker);
    if ('skipped' in aiSetup) {
      console.log(`Skipping aspect ${position}: ${aspect.name} (${aiSetup.skipped.reason})`);
      return aiSetup;
    }
    // A run that already uses more memory than allowed starts no further aspects.
    const memoryReason = memoryLimitReason(context.config.largeRepository?.maxMemoryMb);
    if (memoryReason !== undefined) {
      console.warn(`Skipping aspect ${position}: ${aspect.name} (${memoryReason})`);
      return { skipped: { aspectId: aspect.id, aspectName: aspect.name, reason: memoryReason } };
    }
    // On a large repository, an aspect that analyses each file on its own sees a sample.
    const samplingPlan = samplingPlanFor(aspect, context);
    const aspectContext =
      samplingPlan === undefined
        ? aiSetup.context
        : withSampledFiles(aiSetup.context, samplingPlan);

    const timeoutMs = this.resolveTimeout(aspect, context.config);
    console.log(`Starting aspect ${position}: ${aspect.name}`);
    const profile = timingSlots === undefined ? undefined : startAspectProfile(aspectContext);

    let timeoutHandle: ReturnType<typeof setTimeout> | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutHandle = setTimeout(() => {
        reject(new AspectTimeoutError(aspect.name, timeoutMs / 1000));
      }, timeoutMs);
      timeoutHandle.unref();
    });

    const runContext = profile?.context ?? aspectContext;
    let run: Promise<AspectResult> | undefined;
    try {
      run = aspect.run(runContext);
      let result: AspectResult;
      try {
        result = await Promise.race([run, timeoutPromise]);
      } catch (error: unknown) {
        if (!isRetryableAiFailure(aspect, aspectContext, error)) throw error;
        // AI providers fail transiently (overload, dropped connection). One more attempt,
        // within the same timeout, before the aspect counts as failed.
        const reason = error instanceof Error ? error.message : String(error);
        console.warn(`Retrying aspect ${position}: ${aspect.name} after an error: ${reason}`);
        run = aspect.run(runContext);
        result = await Promise.race([run, timeoutPromise]);
      }
      if (samplingPlan !== undefined) result = withSampling(result, samplingPlan);
      console.log(
        `Completed aspect ${position}: ${aspect.name} (score: ${result.score.toString()})`,
      );
      // A result the AI budget cut short, or whose AI analysis is incomplete (a failed chunk,
      // a truncated response), must not be reused: a rerun should complete the analysis.
      if (
        cacheKey !== undefined &&
        aiUsageTracker?.isLimited(aspect.id) !== true &&
        !isCoverageIncomplete(result.aiCoverage)
      ) {
        cacheContext?.cache.set(aspect.id, cacheKey, result);
      }
      return { result };
    } catch (error: unknown) {
      if (error instanceof AspectSkippedError) {
        console.log(`Skipping aspect ${position}: ${aspect.name} (${error.reason})`);
        return { skipped: { aspectId: aspect.id, aspectName: aspect.name, reason: error.reason } };
      }
      const isTimeout = error instanceof AspectTimeoutError;

      if (isTimeout) {
        console.error(`Timeout running aspect ${position}: ${aspect.name}`);
      } else {
        console.error(`Error running aspect ${position}: ${aspect.name}:`, error);
      }

      const failed = toFailedAspect(aspect, error, timeoutMs);
      // Only a timeout leaves the aspect's own work running.
      return isTimeout && run !== undefined ? { failed, abandonedRun: run } : { failed };
    } finally {
      clearTimeout(timeoutHandle);
      if (profile !== undefined && timingSlots !== undefined) {
        timingSlots[index] = profile.finish(aspect);
      }
    }
  }

  /**
   * The context an aspect runs with: its AI calls are tracked, and once the AI budget is used
   * up, it gets no AI service, so it falls back to static analysis. An aspect that cannot work
   * without AI is skipped instead, so it does not lower the score with a zero.
   */
  private aspectContextFor(
    aspect: AuditAspect,
    context: AuditContext,
    aiUsageTracker: AiUsageTracker | undefined,
  ): { readonly context: AuditContext } | { readonly skipped: SkippedAspect } {
    if (aiUsageTracker === undefined || context.aiService === undefined) return { context };
    if (!aiUsageTracker.isBudgetExhausted()) {
      return {
        context: withAiService(context, aiUsageTracker.serviceFor(aspect, context.aiService)),
      };
    }

    if (aspect.aiMode !== undefined) aiUsageTracker.markLimited(aspect);
    if (aspect.aiMode === 'required') {
      const limitUsd = context.config.aiCost?.budgetUsd ?? 0;
      return {
        skipped: {
          aspectId: aspect.id,
          aspectName: aspect.name,
          reason: `AI budget of ${formatUsd(limitUsd)} was used up before this aspect ran`,
        },
      };
    }
    return { context: withAiService(context, undefined) };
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
      // An issue about the aspect's own tooling is not a critical finding in the code.
      return result.issues.some(
        (issue) =>
          issue.severity === 'critical' &&
          issue.isExecutionFailure !== true &&
          // A finding a second model disputed is reported but must not fail the gate.
          !isDisputedByConsensus(issue),
      );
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

/**
 * Aspects skipped while running (e.g. the AI budget was used up) together with the ones
 * left out before the run (e.g. Docker unavailable), as an `AuditResult` fragment.
 */
export function mergeSkippedAspects(
  runSkipped: ReadonlyArray<SkippedAspect> | undefined,
  selectionSkipped: ReadonlyArray<SkippedAspect>,
): { readonly skippedAspects?: ReadonlyArray<SkippedAspect> } {
  const skippedAspects = [...selectionSkipped, ...(runSkipped ?? [])];
  return skippedAspects.length === 0 ? {} : { skippedAspects };
}
