import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

import { type CodebaseIndex, type ModuleFacts } from './CodebaseIndex';
import { formatModuleFacts } from './CodebaseQuery';
import { type EmbeddingProvider } from '../services/OllamaEmbeddingProvider';
import { resolveCacheFilePath } from '../utils/resultCache';

/** The embedding of one module, with the hash of the text it was computed from. */
export interface StoredEmbedding {
  readonly hash: string;
  readonly vector: ReadonlyArray<number>;
}

/** Module embeddings persisted between runs, keyed by project-relative file path. */
export interface EmbeddingStore {
  readonly version: 1;
  /** The provider and model the vectors come from; another one makes them unusable. */
  readonly providerId: string;
  readonly entries: Readonly<Record<string, StoredEmbedding>>;
}

/** What an update of the store did. */
export interface EmbeddingStoreUpdate {
  readonly store: EmbeddingStore;
  /** Modules that were new or changed and were embedded in this run. */
  readonly embeddedCount: number;
  /** Modules whose stored embedding was still current. */
  readonly reusedCount: number;
  /** Stored modules that no longer exist in the index. */
  readonly removedCount: number;
}

export const embeddingStoreFileName = '.techaudit-embeddings.json';

/** Characters of a module's source that go into its embedding, after its structural facts. */
const sourceCharacterBudget = 4000;

/**
 * Where the embedding store lives: next to the result cache (`.techaudit-cache.json`, or the
 * configured `cache.path`), so both are kept or cleaned up together.
 */
export function resolveEmbeddingStorePath(
  projectRoot: string,
  configuredCachePath: string | undefined,
): string {
  return path.join(
    path.dirname(resolveCacheFilePath(projectRoot, configuredCachePath)),
    embeddingStoreFileName,
  );
}

function isStoredEmbedding(value: unknown): value is StoredEmbedding {
  if (typeof value !== 'object' || value === null) return false;
  const { hash, vector } = value as { readonly hash?: unknown; readonly vector?: unknown };
  return (
    typeof hash === 'string' &&
    Array.isArray(vector) &&
    vector.every((item) => typeof item === 'number')
  );
}

/** Reads the store; undefined when it is missing or not a store this version can use. */
export async function loadEmbeddingStore(filePath: string): Promise<EmbeddingStore | undefined> {
  let raw: unknown;
  try {
    const content = await fs.readFile(filePath);
    raw = JSON.parse(content.toString('utf8')) as unknown;
  } catch {
    return undefined;
  }
  if (typeof raw !== 'object' || raw === null) return undefined;
  const { version, providerId, entries } = raw as {
    readonly version?: unknown;
    readonly providerId?: unknown;
    readonly entries?: unknown;
  };
  if (version !== 1 || typeof providerId !== 'string') return undefined;
  if (typeof entries !== 'object' || entries === null || Array.isArray(entries)) return undefined;
  const validEntries = Object.fromEntries(
    Object.entries(entries as Readonly<Record<string, unknown>>).filter(
      (entry): entry is [string, StoredEmbedding] => isStoredEmbedding(entry[1]),
    ),
  );
  return { version: 1, providerId, entries: validEntries };
}

/** Writes the store, creating its directory (a nested `cache.path`) when needed. */
export async function saveEmbeddingStore(filePath: string, store: EmbeddingStore): Promise<void> {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, `${JSON.stringify(store)}\n`, 'utf8');
}

/** The text a module is embedded from: its structural facts, then the start of its source. */
export function embeddingTextFor(module: ModuleFacts, source: string): string {
  return `${formatModuleFacts(module)}\n${source.slice(0, sourceCharacterBudget)}`;
}

function hashText(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

/**
 * Brings the store up to date with the index: modules whose embedding text (facts plus source)
 * hashes the same as before keep their stored vector, and only new or changed modules are
 * embedded. Modules gone from the index are dropped. A store from another provider is rebuilt,
 * since its vectors are not comparable.
 */
export async function updateEmbeddingStore(
  index: CodebaseIndex,
  readFile: (filePath: string) => Promise<string>,
  provider: EmbeddingProvider,
  previous: EmbeddingStore | undefined,
): Promise<EmbeddingStoreUpdate> {
  const reusable = previous?.providerId === provider.id ? previous.entries : {};
  const entries: Record<string, StoredEmbedding> = {};
  const pending: Array<{
    readonly filePath: string;
    readonly hash: string;
    readonly text: string;
  }> = [];

  for (const module of index.modules) {
    const source = await readFile(module.filePath).catch(() => '');
    const text = embeddingTextFor(module, source);
    const hash = hashText(text);
    const stored = reusable[module.filePath];
    if (stored?.hash === hash) {
      entries[module.filePath] = stored;
    } else {
      pending.push({ filePath: module.filePath, hash, text });
    }
  }

  const vectors = pending.length === 0 ? [] : await provider.embed(pending.map(({ text }) => text));
  for (const [position, { filePath, hash }] of pending.entries()) {
    const vector = vectors[position];
    if (vector !== undefined) entries[filePath] = { hash, vector };
  }

  const indexedPaths = new Set(index.modules.map((module) => module.filePath));
  return {
    store: { version: 1, providerId: provider.id, entries },
    embeddedCount: pending.length,
    reusedCount: index.modules.length - pending.length,
    removedCount: Object.keys(reusable).filter((filePath) => !indexedPaths.has(filePath)).length,
  };
}

function cosineSimilarity(first: ReadonlyArray<number>, second: ReadonlyArray<number>): number {
  if (first.length !== second.length || first.length === 0) return 0;
  let dot = 0;
  let firstNorm = 0;
  let secondNorm = 0;
  for (const [position, value] of first.entries()) {
    const other = second[position] ?? 0;
    dot += value * other;
    firstNorm += value * value;
    secondNorm += other * other;
  }
  return firstNorm === 0 || secondNorm === 0 ? 0 : dot / Math.sqrt(firstNorm * secondNorm);
}

/** Cosine similarity of the question to every stored module, keyed by file path. */
export async function computeSemanticSimilarities(
  question: string,
  store: EmbeddingStore,
  provider: EmbeddingProvider,
): Promise<ReadonlyMap<string, number>> {
  const [questionVector] = await provider.embed([question]);
  if (questionVector === undefined) return new Map();
  return new Map(
    Object.entries(store.entries).map(([filePath, { vector }]) => [
      filePath,
      cosineSimilarity(questionVector, vector),
    ]),
  );
}

/**
 * Loads the store at `storePath`, updates it for `index` and writes it back. The caller decides
 * what to do when the provider fails (for example fall back to keyword ranking).
 */
export async function refreshEmbeddingStore(
  index: CodebaseIndex,
  readFile: (filePath: string) => Promise<string>,
  provider: EmbeddingProvider,
  storePath: string,
): Promise<EmbeddingStoreUpdate> {
  const update = await updateEmbeddingStore(
    index,
    readFile,
    provider,
    await loadEmbeddingStore(storePath),
  );
  if (update.embeddedCount > 0 || update.removedCount > 0) {
    await saveEmbeddingStore(storePath, update.store);
  }
  return update;
}
