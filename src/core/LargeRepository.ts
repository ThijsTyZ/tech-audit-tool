import { createHash } from 'node:crypto';

import {
  type AspectResult,
  type AspectSampling,
  type AuditAspect,
  type AuditContext,
  type LargeRepositoryConfig,
} from '../types';

/** Above this many source files, aspects that support it analyse a sample. */
export const defaultSamplingFileThreshold = 20_000;

/** Source files a sampled aspect analyses. */
export const defaultSampleSize = 5000;

/** Extensions of the files sampling picks from. Every other file is always kept. */
const sampledExtensions: ReadonlyArray<string> = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.vue',
  '.svelte',
];

/** The files a sampled aspect sees instead of the whole project. */
export interface SamplingPlan {
  readonly files: ReadonlyArray<string>;
  readonly sampling: AspectSampling;
}

export function isSampledSourceFile(filePath: string): boolean {
  return sampledExtensions.some((extension) => filePath.endsWith(extension));
}

function sampleRank(filePath: string): string {
  return createHash('sha256').update(filePath).digest('hex');
}

/**
 * Picks `sampleSize` files by the hash of their path: the same files on every run, and
 * spread across the whole tree instead of the first directories alphabetically. Adding or
 * removing a file changes the sample by at most that one file.
 */
export function selectSample(
  files: ReadonlyArray<string>,
  sampleSize: number,
): ReadonlyArray<string> {
  if (files.length <= sampleSize) return files;
  const picked = new Set(
    files
      .map((filePath) => ({ filePath, rank: sampleRank(filePath) }))
      .toSorted((first, second) => first.rank.localeCompare(second.rank))
      .slice(0, sampleSize)
      .map(({ filePath }) => filePath),
  );
  // Keep the project's own order, so aspects see the files as they would without sampling.
  return files.filter((filePath) => picked.has(filePath));
}

/**
 * The sample for a project with more source files than `fileThreshold`, or undefined when
 * the project is small enough to analyse completely.
 */
export function planSampling(
  files: ReadonlyArray<string>,
  config: LargeRepositoryConfig | undefined,
): SamplingPlan | undefined {
  const threshold = config?.fileThreshold ?? defaultSamplingFileThreshold;
  const sampleSize = config?.sampleSize ?? defaultSampleSize;
  const sourceFiles = files.filter((filePath) => isSampledSourceFile(filePath));
  if (sourceFiles.length <= threshold || sourceFiles.length <= sampleSize) return undefined;

  const sample = new Set(selectSample(sourceFiles, sampleSize));
  return {
    files: files.filter((filePath) => !isSampledSourceFile(filePath) || sample.has(filePath)),
    sampling: { analysedFileCount: sample.size, totalFileCount: sourceFiles.length },
  };
}

const plans = new WeakMap<
  ReadonlyArray<string>,
  { readonly config: LargeRepositoryConfig | undefined; readonly plan: SamplingPlan | undefined }
>();

/** {@link planSampling} for the run's file list and config, computed once per run. */
function cachedPlan(context: AuditContext): SamplingPlan | undefined {
  const config = context.config.largeRepository;
  const cached = plans.get(context.files);
  if (cached !== undefined && cached.config === config) return cached.plan;
  const plan = planSampling(context.files, config);
  plans.set(context.files, { config, plan });
  return plan;
}

/**
 * The sample `aspect` runs on, if any. Only aspects that analyse each file on its own opt in
 * (`canBeSampled`); a PR review already analyses only the changed files.
 */
export function samplingPlanFor(
  aspect: AuditAspect,
  context: AuditContext,
): SamplingPlan | undefined {
  if (aspect.canBeSampled !== true || context.isPullRequestMode) return undefined;
  return cachedPlan(context);
}

/** `context` with `files` replaced by the sample. */
export function withSampledFiles(context: AuditContext, plan: SamplingPlan): AuditContext {
  return new Proxy(context, {
    get(target, property): unknown {
      if (property === 'files') return plan.files;
      return Reflect.get(target, property, target) as unknown;
    },
  });
}

/** Records on the result that it covers only a sample. */
export function withSampling(result: AspectResult, plan: SamplingPlan): AspectResult {
  return { ...result, sampling: plan.sampling };
}

/** The report line for a sampled aspect. */
export function formatSamplingNote(sampling: AspectSampling): string {
  const percentage = Math.round((sampling.analysedFileCount / sampling.totalFileCount) * 100);
  return (
    `Sampled: analysed ${sampling.analysedFileCount.toLocaleString('en-US')} of ` +
    `${sampling.totalFileCount.toLocaleString('en-US')} source files (${percentage.toString()}%); ` +
    'findings and score cover only the sample.'
  );
}

const bytesPerMegabyte = 1024 * 1024;

/**
 * Why an aspect may not start: the process already uses more memory (resident set size) than
 * `maxMemoryMb`. Undefined when there is no limit or the process is below it.
 */
export function memoryLimitReason(
  maxMemoryMb: number | undefined,
  residentBytes: number = process.memoryUsage().rss,
): string | undefined {
  if (maxMemoryMb === undefined) return undefined;
  const usedMb = Math.round(residentBytes / bytesPerMegabyte);
  if (usedMb <= maxMemoryMb) return undefined;
  return `memory limit reached before this aspect started (${usedMb.toString()} MB used, limit ${maxMemoryMb.toString()} MB)`;
}
