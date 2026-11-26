import { createHash } from 'node:crypto';

import { type AuditResult, type BenchmarkComparison } from '../types';
import { type ProjectProfile } from './ProjectProfileDetector';
import { trimTrailing } from '../utils/trimTrailing';

/**
 * Shared contract between the audit CLI (which submits) and the self-hostable
 * benchmark server (which aggregates). Privacy by construction: a submission
 * carries only per-aspect scores, a coarse cohort, and a salted one-way project
 * hash — never code, file paths, issue text, or repository names.
 *
 * The audit's own overall score is deliberately not submitted: it depends on the
 * selected aspects and configured weights, so it isn't comparable across projects.
 * The server derives a comparable overall score instead (see
 * `computeBenchmarkComparison`).
 */

export const benchmarkSchemaVersion = 1;

/**
 * k-anonymity floor: percentiles are only reported against a cohort containing
 * at least this many distinct projects, so a single submission can't be singled out.
 */
export const minimumCohortSize = 5;

export const benchmarkFrameworks = [
  'next',
  'nuxt',
  'react',
  'vue',
  'angular',
  'node',
  'other',
] as const;
export type BenchmarkFramework = (typeof benchmarkFrameworks)[number];

export const benchmarkSizeBuckets = ['small', 'medium', 'large'] as const;
export type BenchmarkSizeBucket = (typeof benchmarkSizeBuckets)[number];

export interface BenchmarkCohort {
  readonly framework: BenchmarkFramework;
  readonly sizeBucket: BenchmarkSizeBucket;
}

export interface BenchmarkSubmission {
  readonly schemaVersion: typeof benchmarkSchemaVersion;
  /** Salted SHA-256 of the project identity; lets the server keep one entry per project. */
  readonly projectId: string;
  readonly cohort: BenchmarkCohort;
  /** Scores of the aspects that ran successfully; at least one. */
  readonly aspectScores: Readonly<Record<string, number>>;
}

export type BenchmarkSubmissionParseResult =
  | { readonly isValid: true; readonly submission: BenchmarkSubmission }
  | { readonly isValid: false; readonly error: string };

const smallProjectFileLimit = 100;
const mediumProjectFileLimit = 1000;
const maximumAspectCount = 200;
const projectIdPattern = /^[a-f0-9]{64}$/;
const aspectIdPattern = /^[a-z0-9][a-z0-9-]{0,63}$/;

export function detectBenchmarkFramework(profile: ProjectProfile): BenchmarkFramework {
  if (profile.hasNextJs) return 'next';
  if (profile.hasNuxt) return 'nuxt';
  if (profile.hasReact) return 'react';
  if (profile.hasVue) return 'vue';
  if (profile.hasAngular) return 'angular';
  if (profile.hasServer) return 'node';
  return 'other';
}

export function getBenchmarkSizeBucket(fileCount: number): BenchmarkSizeBucket {
  if (fileCount < smallProjectFileLimit) return 'small';
  if (fileCount < mediumProjectFileLimit) return 'medium';
  return 'large';
}

export function formatCohort(cohort: BenchmarkCohort): string {
  return `${cohort.framework}/${cohort.sizeBucket}`;
}

/**
 * Reduces a git remote URL to a stable identity: no protocol, credentials, or
 * `.git` suffix, lower-cased, so `git@github.com:Org/Repo.git` and
 * `https://token@github.com/org/repo` map to the same project.
 */
export function normalizeProjectIdentity(remoteUrl: string): string {
  const identity = remoteUrl
    .trim()
    .toLowerCase()
    .replace(/^[a-z+]+:\/\//, '')
    .replace(/^[^@/]+@/, '')
    .replace(':', '/')
    .replace(/\.git$/, '');
  return trimTrailing(identity, '/');
}

/**
 * One-way project id. The salt (`BENCHMARK_SALT`) should be an org-wide secret
 * unknown to the server operator; without it a server could confirm a guessed
 * repository by hashing its URL.
 */
export function createAnonymousProjectId(identity: string, salt: string): string {
  return createHash('sha256').update(`tech-audit-benchmark:${salt}:${identity}`).digest('hex');
}

/**
 * Builds the anonymous payload. Aspects that failed to run are excluded: their
 * score reflects a tooling failure, not code quality, and would skew peers.
 */
export function buildBenchmarkSubmission(
  result: AuditResult,
  cohort: BenchmarkCohort,
  projectId: string,
): BenchmarkSubmission {
  const aspectScores: Record<string, number> = {};
  for (const aspect of result.aspects) {
    const hasExecutionFailure = aspect.issues.some((issue) => issue.isExecutionFailure === true);
    if (!hasExecutionFailure) {
      aspectScores[aspect.aspectId] = Math.round(aspect.score);
    }
  }

  return {
    schemaVersion: benchmarkSchemaVersion,
    projectId,
    cohort,
    aspectScores,
  };
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isScore(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 100;
}

function isOneOf<T extends string>(values: ReadonlyArray<T>, value: unknown): value is T {
  return typeof value === 'string' && (values as ReadonlyArray<string>).includes(value);
}

/**
 * Strictly validates untrusted input (the server's request body, or a stored
 * entry read back from disk). Anything beyond the documented fields is dropped.
 */
export function parseBenchmarkSubmission(value: unknown): BenchmarkSubmissionParseResult {
  if (!isRecord(value)) {
    return { isValid: false, error: 'Submission must be a JSON object' };
  }
  if (value['schemaVersion'] !== benchmarkSchemaVersion) {
    return {
      isValid: false,
      error: `Unsupported schemaVersion (expected ${benchmarkSchemaVersion.toString()})`,
    };
  }
  const projectId = value['projectId'];
  if (typeof projectId !== 'string' || !projectIdPattern.test(projectId)) {
    return { isValid: false, error: 'projectId must be a lowercase SHA-256 hex digest' };
  }
  const cohort = value['cohort'];
  if (
    !isRecord(cohort) ||
    !isOneOf(benchmarkFrameworks, cohort['framework']) ||
    !isOneOf(benchmarkSizeBuckets, cohort['sizeBucket'])
  ) {
    return { isValid: false, error: 'cohort must have a known framework and sizeBucket' };
  }
  const rawAspectScores = value['aspectScores'];
  if (!isRecord(rawAspectScores)) {
    return { isValid: false, error: 'aspectScores must be an object' };
  }
  const aspectEntries = Object.entries(rawAspectScores);
  if (aspectEntries.length === 0) {
    return { isValid: false, error: 'aspectScores must contain at least one aspect' };
  }
  if (aspectEntries.length > maximumAspectCount) {
    return {
      isValid: false,
      error: `aspectScores may contain at most ${maximumAspectCount.toString()} aspects`,
    };
  }
  const aspectScores: Record<string, number> = {};
  for (const [aspectId, score] of aspectEntries) {
    if (!aspectIdPattern.test(aspectId) || !isScore(score)) {
      return {
        isValid: false,
        error: 'aspectScores keys must be aspect ids and values integers between 0 and 100',
      };
    }
    aspectScores[aspectId] = score;
  }

  return {
    isValid: true,
    submission: {
      schemaVersion: benchmarkSchemaVersion,
      projectId,
      cohort: { framework: cohort['framework'], sizeBucket: cohort['sizeBucket'] },
      aspectScores,
    },
  };
}

/**
 * Mid-rank percentile: share of peers scoring below `score`, with ties counted
 * half, so a project in a cohort of identical scores lands at the 50th percentile.
 */
export function calculatePercentile(peerScores: ReadonlyArray<number>, score: number): number {
  if (peerScores.length === 0) return 0;
  const belowCount = peerScores.filter((peerScore) => peerScore < score).length;
  const equalCount = peerScores.filter((peerScore) => peerScore === score).length;
  return Math.round(((belowCount + equalCount / 2) / peerScores.length) * 100);
}

/** Unweighted mean over `aspectIds`, or `undefined` when a score is missing. */
function getMeanScore(
  aspectScores: Readonly<Record<string, number>>,
  aspectIds: ReadonlyArray<string>,
): number | undefined {
  let total = 0;
  for (const aspectId of aspectIds) {
    const score = aspectScores[aspectId];
    if (score === undefined) return undefined;
    total += score;
  }
  return total / aspectIds.length;
}

/**
 * Ranks a submission against stored peers (one entry per project, which may
 * include the submission itself). Uses the exact cohort when it meets the
 * k-anonymity floor, otherwise falls back to all projects; returns `undefined`
 * when even that is too small, or when nothing could be ranked.
 *
 * - Aspect percentiles use every peer that ran that aspect (omitted below the floor).
 * - The overall percentile compares the unweighted mean of the submitter's
 *   aspects against the same mean for peers that ran all of those aspects, so
 *   aspect selection and configured weights can't distort the comparison.
 */
export function computeBenchmarkComparison(
  submission: BenchmarkSubmission,
  peers: ReadonlyArray<BenchmarkSubmission>,
): BenchmarkComparison | undefined {
  const cohortKey = formatCohort(submission.cohort);
  const cohortPeers = peers.filter((peer) => formatCohort(peer.cohort) === cohortKey);
  const isFallbackCohort = cohortPeers.length < minimumCohortSize;
  const comparisonPeers = isFallbackCohort ? peers : cohortPeers;
  if (comparisonPeers.length < minimumCohortSize) {
    return undefined;
  }

  const aspectPercentiles: Record<string, number> = {};
  for (const [aspectId, score] of Object.entries(submission.aspectScores)) {
    const peerScores = comparisonPeers.flatMap((peer) => {
      const peerScore = peer.aspectScores[aspectId];
      return peerScore === undefined ? [] : [peerScore];
    });
    if (peerScores.length >= minimumCohortSize) {
      aspectPercentiles[aspectId] = calculatePercentile(peerScores, score);
    }
  }

  const aspectIds = Object.keys(submission.aspectScores);
  const ownMean = getMeanScore(submission.aspectScores, aspectIds);
  const peerMeans = comparisonPeers.flatMap((peer) => {
    const peerMean = getMeanScore(peer.aspectScores, aspectIds);
    return peerMean === undefined ? [] : [peerMean];
  });
  const overallPercentile =
    ownMean !== undefined && peerMeans.length >= minimumCohortSize
      ? calculatePercentile(peerMeans, ownMean)
      : undefined;

  if (overallPercentile === undefined && Object.keys(aspectPercentiles).length === 0) {
    return undefined;
  }

  return {
    cohort: isFallbackCohort ? 'all' : cohortKey,
    cohortSize: comparisonPeers.length,
    isFallbackCohort,
    ...(overallPercentile === undefined ? {} : { overallPercentile }),
    aspectPercentiles,
  };
}

function isPercentile(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

const validCohortLabels: ReadonlySet<string> = new Set([
  'all',
  ...benchmarkFrameworks.flatMap((framework) =>
    benchmarkSizeBuckets.map((sizeBucket) => formatCohort({ framework, sizeBucket })),
  ),
]);

/**
 * Validates a server response before it is trusted into the report. Only known
 * cohort labels and aspect ids are accepted, so a hostile server can't inject
 * Markdown/HTML through them.
 */
export function parseBenchmarkComparison(value: unknown): BenchmarkComparison | undefined {
  if (!isRecord(value)) return undefined;
  const { cohort, cohortSize, isFallbackCohort, overallPercentile, aspectPercentiles } = value;
  if (
    typeof cohort !== 'string' ||
    !validCohortLabels.has(cohort) ||
    typeof cohortSize !== 'number' ||
    !Number.isInteger(cohortSize) ||
    cohortSize < minimumCohortSize ||
    typeof isFallbackCohort !== 'boolean' ||
    isFallbackCohort !== (cohort === 'all') ||
    (overallPercentile !== undefined && !isPercentile(overallPercentile)) ||
    !isRecord(aspectPercentiles)
  ) {
    return undefined;
  }
  const validAspectPercentiles: Record<string, number> = {};
  for (const [aspectId, percentile] of Object.entries(aspectPercentiles)) {
    if (aspectIdPattern.test(aspectId) && isPercentile(percentile)) {
      validAspectPercentiles[aspectId] = percentile;
    }
  }
  return {
    cohort,
    cohortSize,
    isFallbackCohort,
    ...(overallPercentile === undefined ? {} : { overallPercentile }),
    aspectPercentiles: validAspectPercentiles,
  };
}
