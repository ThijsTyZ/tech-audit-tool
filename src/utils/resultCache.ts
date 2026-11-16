import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { type AspectId, type AspectResult, type AuditConfig, type AuditContext } from '../types';

const defaultCacheFileName = '.techaudit-cache.json';

/**
 * Bumped whenever the cache entry shape or hashing inputs change, so stale
 * entries from an older version of this tool are ignored rather than
 * misinterpreted.
 *
 * Version 2: AI aspects no longer turn a provider failure into a score-0 result (the runner
 * lists it under `failedAspects` instead), so entries that may still hold such a result are
 * dropped and the aspect runs again.
 */
const cacheSchemaVersion = 2;

interface CacheEntry {
  readonly schemaVersion: number;
  readonly fileSetHash: string;
  readonly configHash: string;
  readonly result: AspectResult;
}

interface CacheFileShape {
  readonly entries?: Readonly<Record<string, CacheEntry>>;
}

function isValidCacheEntry(value: unknown): value is CacheEntry {
  if (typeof value !== 'object' || value === null) return false;
  const entry = value as Record<string, unknown>;
  return (
    typeof entry['schemaVersion'] === 'number' &&
    typeof entry['fileSetHash'] === 'string' &&
    typeof entry['configHash'] === 'string' &&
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
 * Persists `AspectResult`s across runs, keyed by aspect id plus a hash of the
 * inspected files and the resolved config. A cache hit lets `AuditRunner` skip
 * re-running an aspect entirely when nothing relevant has changed.
 */
export class ResultCache {
  private readonly entries = new Map<string, CacheEntry>();
  private isDirty = false;

  private constructor(private readonly cacheFilePath: string) {}

  public static async load(cacheFilePath: string): Promise<ResultCache> {
    const cache = new ResultCache(cacheFilePath);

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

  public get(
    aspectId: AspectId,
    fileSetHash: string,
    configHash: string,
  ): AspectResult | undefined {
    const entry = this.entries.get(aspectId);
    if (entry === undefined) return undefined;
    if (entry.schemaVersion !== cacheSchemaVersion) return undefined;
    if (entry.fileSetHash !== fileSetHash) return undefined;
    if (entry.configHash !== configHash) return undefined;
    return entry.result;
  }

  public set(
    aspectId: AspectId,
    fileSetHash: string,
    configHash: string,
    result: AspectResult,
  ): void {
    this.entries.set(aspectId, {
      schemaVersion: cacheSchemaVersion,
      fileSetHash,
      configHash,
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
