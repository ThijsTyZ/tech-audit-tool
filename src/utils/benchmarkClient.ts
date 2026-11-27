import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  type BenchmarkSubmission,
  buildBenchmarkSubmission,
  createAnonymousProjectId,
  detectBenchmarkFramework,
  getBenchmarkSizeBucket,
  normalizeProjectIdentity,
  parseBenchmarkComparison,
} from '../core/Benchmark';
import { detectProjectProfile } from '../core/ProjectProfileDetector';
import { type AuditResult, type BenchmarkComparison } from '../types';
import { trimTrailing } from './trimTrailing';

const execFileAsync = promisify(execFile);

const benchmarkRequestTimeoutMs = 10_000;

export interface BenchmarkRequestOptions {
  readonly serverUrl: string;
  readonly submission: BenchmarkSubmission;
  readonly token?: string;
}

/**
 * Submits anonymous scores to a benchmark server and returns this project's
 * percentiles, or `undefined` while the cohort is below the k-anonymity floor.
 * Throws on network, HTTP, or malformed-response errors.
 */
export async function requestBenchmark(
  options: BenchmarkRequestOptions,
): Promise<BenchmarkComparison | undefined> {
  const endpoint = `${trimTrailing(options.serverUrl, '/')}/v1/submissions`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (options.token !== undefined) {
    headers['authorization'] = `Bearer ${options.token}`;
  }

  const response = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(options.submission),
    signal: AbortSignal.timeout(benchmarkRequestTimeoutMs),
  });
  if (!response.ok) {
    const errorBody = await response.text().catch(() => '');
    throw new Error(
      `Benchmark server responded ${response.status.toString()}${errorBody ? `: ${errorBody}` : ''}`,
    );
  }

  const body = (await response.json()) as { readonly benchmark?: unknown };
  if (body.benchmark === null) {
    return undefined;
  }
  const comparison = parseBenchmarkComparison(body.benchmark);
  if (comparison === undefined) {
    throw new Error('Benchmark server returned a malformed response');
  }
  return comparison;
}

/**
 * Stable identity for a project: its normalized `origin` remote when available
 * (identical across clones and CI runners), otherwise its absolute path.
 * Never sent anywhere — only its salted hash is.
 */
export async function resolveProjectIdentity(projectPath: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['config', '--get', 'remote.origin.url'], {
      cwd: projectPath,
    });
    const remoteUrl = stdout.trim();
    if (remoteUrl !== '') {
      const repositoryIdentity = normalizeProjectIdentity(remoteUrl);
      // Sub-projects of a monorepo share the remote; keep them apart by their relative path.
      const { stdout: topLevel } = await execFileAsync('git', ['rev-parse', '--show-toplevel'], {
        cwd: projectPath,
      });
      const relativePath = path.relative(topLevel.trim(), projectPath).split(path.sep).join('/');
      return relativePath === '' ? repositoryIdentity : `${repositoryIdentity}#${relativePath}`;
    }
  } catch {
    // Not a git repository or no origin remote: fall back to the path.
  }
  return path.resolve(projectPath);
}

export interface PeerBenchmarkOptions {
  readonly serverUrl: string;
  readonly salt: string;
  readonly token?: string;
}

/** Builds the anonymous submission for an audited project and requests its percentiles. */
export async function runPeerBenchmark(
  result: AuditResult,
  projectPath: string,
  options: PeerBenchmarkOptions,
): Promise<BenchmarkComparison | undefined> {
  const profile = await detectProjectProfile(projectPath);
  const cohort = {
    framework: detectBenchmarkFramework(profile),
    sizeBucket: getBenchmarkSizeBucket(result.filesScanned?.length ?? 0),
  };
  const projectId = createAnonymousProjectId(
    await resolveProjectIdentity(projectPath),
    options.salt,
  );
  const submission = buildBenchmarkSubmission(result, cohort, projectId);
  if (Object.keys(submission.aspectScores).length === 0) {
    throw new Error('No successfully executed aspects to benchmark');
  }
  return requestBenchmark({
    serverUrl: options.serverUrl,
    submission,
    ...(options.token === undefined ? {} : { token: options.token }),
  });
}
