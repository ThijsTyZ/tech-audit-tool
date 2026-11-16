import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { type AspectId, type AspectResult, type AuditConfig, type AuditContext } from '../types';
import { toolVersion as currentToolVersion } from '../version';

const defaultCacheFileName = '.techaudit-cache.json';

/**
 * How long a cached result stays valid for aspects whose data changes without a file changing:
 * vulnerability advisories, registry metadata, or a "last N days" window of git history.
 */
export const timeDependentCacheTtlMs = 24 * 60 * 60 * 1000;

/**
 * Bumped whenever the cache entry shape or hashing inputs change, so entries of another shape
 * are ignored rather than misinterpreted. Entries are also tied to the tool version that wrote
 * them (`toolVersion`), so a release with changed aspect logic re-runs every aspect; this
 * number only matters between builds of the same version.
 *
 * Version 2: AI aspects no longer turn a provider failure into a score-0 result (the runner
 * lists it under `failedAspects` instead), so entries that may still hold such a result are
 * dropped and the aspect runs again.
 *
 * Version 3: entries record the tool version, a hash of the aspect's extra cache inputs (git
 * `HEAD`, AI model) and when they were written.
 */
const cacheSchemaVersion = 3;

/** Everything a cached result is keyed on besides the aspect id. */
export interface ResultCacheKey {
  readonly fileSetHash: string;
  readonly configHash: string;
  /** Hash of the aspect's extra cache inputs (`AuditAspect.cacheInputs`). */
  readonly inputsHash: string;
}

/** A cached result together with the time it was computed. */
export interface CachedResult {
  readonly result: AspectResult;
  /** When the result was computed, in milliseconds since the epoch. */
  readonly cachedAtMs: number;
}

interface CacheEntry extends ResultCacheKey {
  readonly schemaVersion: number;
  readonly toolVersion: string;
  readonly cachedAtMs: number;
  readonly result: AspectResult;
}

interface CacheFileShape {
  readonly entries?: Readonly<Record<string, CacheEntry>>;
}

function isValidCacheEntry(value: unknown): value is CacheEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    entry['schemaVersion'] === cacheSchemaVersion &&
    typeof entry['toolVersion'] === 'string' &&
    typeof entry['fileSetHash'] === 'string' &&
    typeof entry['configHash'] === 'string' &&
    typeof entry['inputsHash'] === 'string' &&
    typeof entry['cachedAtMs'] === 'number' &&
    typeof entry['result'] === 'object' &&
    entry['result'] !== null
  );
}

/** Resolves the on-disk cache file path from a project root and optional override. */
export function resolveCacheFilePath(
  projectRoot: string,
  configuredPath: string | undefined,
): string {
  return path.resolve(projectRoot, configuredPath ?? defaultCacheFileName);
}

/** Stable content hash over a file set, used to detect "nothing relevant changed" between runs. */
export async function computeFileSetHash(
  context: AuditContext,
  files: ReadonlyArray<string>,
): Promise<string> {
  const sortedFiles = files.toSorted((a, b) => a.localeCompare(b));
  // eslint-disable-next-line sonarjs/hashing -- non-cryptographic use: stable cache-invalidation fingerprint
  const hash = createHash('sha1');

  for (const file of sortedFiles) {
    hash.update(file);
    hash.update('\0');
    try {
      hash.update(await context.readFile(file));
    } catch {
      hash.update('<unreadable>');
    }
    hash.update('\0');
  }

  return hash.digest('hex');
}

/** Stable hash over the resolved audit config, so a config change invalidates cached results. */
export function computeConfigHash(config: AuditConfig): string {
  // eslint-disable-next-line sonarjs/hashing -- non-cryptographic use: stable cache-invalidation fingerprint
  return createHash('sha1').update(JSON.stringify(config)).digest('hex');
}

/**
 * Stable hash over an aspect's extra cache inputs, given as name/value pairs. An aspect without
 * extra inputs hashes to the same value on every run.
 */
export function computeInputsHash(inputs: Readonly<Record<string, string>>): string {
  const sortedPairs = Object.entries(inputs).toSorted(([first], [second]) =>
    first.localeCompare(second),
  );
  // eslint-disable-next-line sonarjs/hashing -- non-cryptographic use: stable cache-invalidation fingerprint
  return createHash('sha1').update(JSON.stringify(sortedPairs)).digest('hex');
}

/** Human-readable age of a cached result, e.g. `12m`, `5h` or `3d`. */
export function formatCacheAge(cachedAtMs: number, nowMs: number): string {
  const minutes = Math.max(0, Math.round((nowMs - cachedAtMs) / 60_000));
  if (minutes < 60) return `${minutes.toString()}m`;
  const hours = Math.round(minutes / 60);
  if (hours < 48) return `${hours.toString()}h`;
  return `${Math.round(hours / 24).toString()}d`;
}

/**
 * Persists `AspectResult`s across runs, keyed by aspect id, the tool version, a hash of the
 * inspected files, the resolved config and the aspect's extra cache inputs. A cache hit lets
 * `AuditRunner` skip re-running an aspect entirely when nothing relevant has changed.
 */
export class ResultCache {
  private readonly entries = new Map<string, CacheEntry>();
  private isDirty = false;

  private constructor(
    private readonly cacheFilePath: string,
    private readonly toolVersion: string,
  ) {}

  /**
   * Loads the cache file. `toolVersion` defaults to the running tool's version; entries
   * written by another version are ignored.
   */
  public static async load(
    cacheFilePath: string,
    toolVersion: string = currentToolVersion,
  ): Promise<ResultCache> {
    const cache = new ResultCache(cacheFilePath, toolVersion);

    try {
      const content = await fs.readFile(cacheFilePath);
      const parsed = JSON.parse(content.toString()) as CacheFileShape;
      for (const [aspectId, entry] of Object.entries(parsed.entries ?? {})) {
        if (isValidCacheEntry(entry)) {
          cache.entries.set(aspectId, entry);
        }
      }
    } catch {
      // No cache file yet, or it's unreadable/corrupt — start with an empty cache.
    }

    return cache;
  }

  /**
   * Returns the cached result when every part of `key` matches and, when `maxAgeMs` is given,
   * the entry is no older than that at `nowMs`.
   */
  public get(
    aspectId: AspectId,
    key: ResultCacheKey,
    maxAgeMs?: number,
    nowMs: number = Date.now(),
  ): CachedResult | undefined {
    const entry = this.entries.get(aspectId);
    if (entry === undefined) return undefined;
    if (entry.toolVersion !== this.toolVersion) return undefined;
    if (entry.fileSetHash !== key.fileSetHash) return undefined;
    if (entry.configHash !== key.configHash) return undefined;
    if (entry.inputsHash !== key.inputsHash) return undefined;
    if (maxAgeMs !== undefined && nowMs - entry.cachedAtMs > maxAgeMs) return undefined;
    return { result: entry.result, cachedAtMs: entry.cachedAtMs };
  }

  public set(
    aspectId: AspectId,
    key: ResultCacheKey,
    result: AspectResult,
    nowMs: number = Date.now(),
  ): void {
    this.entries.set(aspectId, {
      schemaVersion: cacheSchemaVersion,
      toolVersion: this.toolVersion,
      fileSetHash: key.fileSetHash,
      configHash: key.configHash,
      inputsHash: key.inputsHash,
      cachedAtMs: nowMs,
      result,
    });
    this.isDirty = true;
  }

  public async save(): Promise<void> {
    if (!this.isDirty) return;

    const entries: Record<string, CacheEntry> = {};
    for (const [aspectId, entry] of this.entries) {
      entries[aspectId] = entry;
    }

    try {
      await fs.mkdir(path.dirname(this.cacheFilePath), { recursive: true });
      await fs.writeFile(this.cacheFilePath, JSON.stringify({ entries }), 'utf8');
      this.isDirty = false;
    } catch (error) {
      console.warn(`Warning: Failed to write aspect result cache to ${this.cacheFilePath}.`, error);
    }
  }
}
