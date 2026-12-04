import { mkdtemp, readFile as readFileFromDisk, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type CodebaseIndex, type ModuleFacts } from './CodebaseIndex';
import {
  computeSemanticSimilarities,
  embeddingStoreFileName,
  loadEmbeddingStore,
  refreshEmbeddingStore,
  resolveEmbeddingStorePath,
  saveEmbeddingStore,
  updateEmbeddingStore,
} from './EmbeddingIndex';
import { type EmbeddingProvider } from '../services/OllamaEmbeddingProvider';

function createModule(filePath: string): ModuleFacts {
  return {
    filePath,
    lineCount: 1,
    exports: [],
    internalImports: [],
    packageImports: [],
    importedBy: [],
    unusedExports: [],
    components: [],
    hooks: [],
    apiCalls: [],
  };
}

function indexOf(...filePaths: ReadonlyArray<string>): CodebaseIndex {
  return { modules: filePaths.map((filePath) => createModule(filePath)), circularDependencies: [] };
}

/** A provider that embeds a text as [length, number of "invoice" mentions] and records calls. */
function createProvider(id = 'test:model'): EmbeddingProvider & {
  readonly calls: Array<ReadonlyArray<string>>;
} {
  const calls: Array<ReadonlyArray<string>> = [];
  return {
    id,
    calls,
    embed: async (texts): Promise<ReadonlyArray<ReadonlyArray<number>>> => {
      calls.push(texts);
      return texts.map((text) => [text.length, text.split('invoice').length - 1]);
    },
  };
}

describe('updateEmbeddingStore', () => {
  const sources: Record<string, string> = {
    'src/a.ts': 'export const a = 1;',
    'src/b.ts': 'export const b = 2;',
  };
  const readFile = async (filePath: string): Promise<string> => {
    const source = sources[filePath];
    if (source === undefined) throw new Error('not found');
    return source;
  };

  it('embeds every module on the first run', async () => {
    const provider = createProvider();

    const update = await updateEmbeddingStore(
      indexOf('src/a.ts', 'src/b.ts'),
      readFile,
      provider,
      undefined,
    );

    expect(update).toMatchObject({ embeddedCount: 2, reusedCount: 0, removedCount: 0 });
    expect(Object.keys(update.store.entries)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(update.store.providerId).toBe('test:model');
  });

  it('only embeds modules whose content changed, and drops removed ones', async () => {
    const provider = createProvider();
    const first = await updateEmbeddingStore(
      indexOf('src/a.ts', 'src/b.ts'),
      readFile,
      provider,
      undefined,
    );
    const unchanged = await updateEmbeddingStore(
      indexOf('src/a.ts', 'src/b.ts'),
      readFile,
      provider,
      first.store,
    );
    const changedSources: Readonly<Record<string, string>> = {
      ...sources,
      'src/a.ts': 'export const a = 42;',
      'src/c.ts': 'export const c = 3;',
    };

    const changed = await updateEmbeddingStore(
      indexOf('src/a.ts', 'src/c.ts'),
      async (filePath: string): Promise<string> => changedSources[filePath] ?? '',
      provider,
      unchanged.store,
    );

    expect(unchanged).toMatchObject({ embeddedCount: 0, reusedCount: 2 });
    expect(changed).toMatchObject({ embeddedCount: 2, reusedCount: 0, removedCount: 1 });
    expect(provider.calls).toHaveLength(2);
    expect(provider.calls[1]?.map((text) => text.split('\n', 1)[0]?.split(' ', 1)[0])).toEqual([
      'src/a.ts',
      'src/c.ts',
    ]);
    expect(Object.keys(changed.store.entries)).toEqual(['src/a.ts', 'src/c.ts']);
  });

  it('rebuilds a store made by another provider', async () => {
    const first = await updateEmbeddingStore(
      indexOf('src/a.ts'),
      readFile,
      createProvider('old:model'),
      undefined,
    );

    const update = await updateEmbeddingStore(
      indexOf('src/a.ts'),
      readFile,
      createProvider('new:model'),
      first.store,
    );

    expect(update).toMatchObject({ embeddedCount: 1, reusedCount: 0, removedCount: 0 });
    expect(update.store.providerId).toBe('new:model');
  });
});

describe('computeSemanticSimilarities', () => {
  it('scores modules by cosine similarity to the question', async () => {
    const provider: EmbeddingProvider = {
      id: 'test:model',
      embed: async () => [[1, 0]],
    };

    const similarities = await computeSemanticSimilarities(
      'Where are invoices created?',
      {
        version: 1,
        providerId: 'test:model',
        entries: {
          'src/billing/invoice.ts': { hash: 'a', vector: [2, 0] },
          'src/ui/button.tsx': { hash: 'b', vector: [0, 3] },
          'src/odd.ts': { hash: 'c', vector: [1, 2, 3] },
        },
      },
      provider,
    );

    expect(similarities).toEqual(
      new Map([
        ['src/billing/invoice.ts', 1],
        ['src/ui/button.tsx', 0],
        ['src/odd.ts', 0],
      ]),
    );
  });
});

describe('embedding store persistence', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(os.tmpdir(), 'embedding-store-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('lives next to the result cache', () => {
    expect(resolveEmbeddingStorePath('/project', undefined)).toBe(
      path.join('/project', embeddingStoreFileName),
    );
    expect(resolveEmbeddingStorePath('/project', '.cache/audit.json')).toBe(
      path.join('/project/.cache', embeddingStoreFileName),
    );
  });

  it('round-trips a store and ignores missing, invalid or malformed files', async () => {
    const storePath = path.join(directory, embeddingStoreFileName);
    expect(await loadEmbeddingStore(storePath)).toBeUndefined();

    await saveEmbeddingStore(storePath, {
      version: 1,
      providerId: 'test:model',
      entries: { 'src/a.ts': { hash: 'h', vector: [0.5, 1] } },
    });
    expect(await loadEmbeddingStore(storePath)).toEqual({
      version: 1,
      providerId: 'test:model',
      entries: { 'src/a.ts': { hash: 'h', vector: [0.5, 1] } },
    });

    await writeFile(storePath, 'not json');
    expect(await loadEmbeddingStore(storePath)).toBeUndefined();

    await writeFile(
      storePath,
      JSON.stringify({
        version: 1,
        providerId: 'test:model',
        entries: { 'src/a.ts': { hash: 'h', vector: [1] }, 'src/b.ts': { hash: 1 } },
      }),
    );
    const partial = await loadEmbeddingStore(storePath);
    expect(Object.keys(partial?.entries ?? {})).toEqual(['src/a.ts']);
  });

  it('creates the directory of a nested store path', async () => {
    const storePath = path.join(directory, '.cache', 'nested', embeddingStoreFileName);
    const store = { version: 1, providerId: 'test:model', entries: {} } as const;

    await saveEmbeddingStore(storePath, store);

    expect(await loadEmbeddingStore(storePath)).toEqual(store);
  });

  it('writes the store only when something changed', async () => {
    const storePath = path.join(directory, embeddingStoreFileName);
    const provider = createProvider();
    const readFile = async (): Promise<string> => 'export const invoice = 1;';

    const first = await refreshEmbeddingStore(indexOf('src/a.ts'), readFile, provider, storePath);
    const written = await readFileFromDisk(storePath, 'utf8');
    await writeFile(storePath, written.replace('\n', '\n\n'));
    const second = await refreshEmbeddingStore(indexOf('src/a.ts'), readFile, provider, storePath);

    expect(first.embeddedCount).toBe(1);
    expect(second).toMatchObject({ embeddedCount: 0, reusedCount: 1 });
    expect(await readFileFromDisk(storePath, 'utf8')).toBe(written.replace('\n', '\n\n'));
  });
});
