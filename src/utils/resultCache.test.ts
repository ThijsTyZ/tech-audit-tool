import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AspectId, type AspectResult, type AuditConfig, type AuditContext } from '../types';
import {
  computeConfigHash,
  computeFileSetHash,
  computeInputsHash,
  resolveCacheFilePath,
  ResultCache,
  type ResultCacheKey,
} from './resultCache';

function makeAspectId(value: string): AspectId {
  return value as AspectId;
}

function makeResult(id: string, score: number): AspectResult {
  return {
    aspectId: makeAspectId(id),
    aspectName: id,
    score,
    summary: 'Test summary',
    details: 'Test details',
    issues: [],
  };
}

function makeKey(fileSetHash: string, configHash: string, inputsHash = 'inputs-1'): ResultCacheKey {
  return { fileSetHash, configHash, inputsHash };
}

function makeContext(fileContentMap: Record<string, string>): AuditContext {
  return {
    projectRoot: '/test',
    files: Object.keys(fileContentMap),
    isPullRequestMode: false,
    config: {},
    getPullRequestCommits: async (): Promise<ReadonlyArray<string>> => [],
    readFile: async (filePath: string): Promise<string> => {
      const content = fileContentMap[filePath];
      if (content === undefined) throw new Error('not found');
      return content;
    },
    fileExists: async (filePath: string) => filePath in fileContentMap,
    getFileSize: async () => 0,
    getChangedFiles: async () => [],
    getDiff: async () => '',
    execCommand: async () => '',
    execCommandWithArgs: async () => '',
    runCommand: async () => ({ stdout: '', stderr: '', exitCode: 0 }),
    getProjectGraph: async () => ({ modules: new Map(), circularDependencies: [] }),
  };
}

describe('resolveCacheFilePath', () => {
  it('defaults to .techaudit-cache.json under the project root', () => {
    expect(resolveCacheFilePath('/repo', undefined)).toBe(
      path.resolve('/repo', '.techaudit-cache.json'),
    );
  });

  it('resolves a configured relative path against the project root', () => {
    expect(resolveCacheFilePath('/repo', 'tmp/cache.json')).toBe(
      path.resolve('/repo', 'tmp/cache.json'),
    );
  });
});

describe('computeFileSetHash', () => {
  it('is stable across calls for the same file content', async () => {
    const context = makeContext({ 'src/a.ts': 'export const a = 1;' });
    const first = await computeFileSetHash(context, context.files);
    const second = await computeFileSetHash(context, context.files);
    expect(first).toBe(second);
  });

  it('changes when a file changes content', async () => {
    const before = makeContext({ 'src/a.ts': 'export const a = 1;' });
    const after = makeContext({ 'src/a.ts': 'export const a = 2;' });

    const beforeHash = await computeFileSetHash(before, before.files);
    const afterHash = await computeFileSetHash(after, after.files);
    expect(beforeHash).not.toBe(afterHash);
  });

  it('is independent of the order files are listed in', async () => {
    const context = makeContext({ 'src/a.ts': 'a', 'src/b.ts': 'b' });
    const forward = await computeFileSetHash(context, ['src/a.ts', 'src/b.ts']);
    const reverse = await computeFileSetHash(context, ['src/b.ts', 'src/a.ts']);
    expect(forward).toBe(reverse);
  });
});

describe('computeConfigHash', () => {
  it('is stable for the same config', () => {
    const config: AuditConfig = { concurrency: 5 };
    expect(computeConfigHash(config)).toBe(computeConfigHash({ concurrency: 5 }));
  });

  it('changes when the config changes', () => {
    const first = computeConfigHash({ concurrency: 5 });
    const second = computeConfigHash({ concurrency: 10 });
    expect(first).not.toBe(second);
  });
});

describe('computeInputsHash', () => {
  it('is independent of the order inputs are listed in', () => {
    expect(computeInputsHash({ 'git-head': 'abc', 'ai-model': 'x' })).toBe(
      computeInputsHash({ 'ai-model': 'x', 'git-head': 'abc' }),
    );
  });

  it('changes when an input value changes', () => {
    expect(computeInputsHash({ 'git-head': 'abc' })).not.toBe(
      computeInputsHash({ 'git-head': 'def' }),
    );
  });
});

describe('ResultCache', () => {
  let testDirectory: string;
  let cacheFilePath: string;

  beforeEach(async () => {
    testDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'result-cache-test-'));
    cacheFilePath = path.join(testDirectory, '.techaudit-cache.json');
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(testDirectory, { recursive: true, force: true });
  });

  it('returns undefined for a cache that was never populated', async () => {
    const cache = await ResultCache.load(cacheFilePath);
    expect(cache.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).toBeUndefined();
  });

  it('returns the cached result on a matching key', async () => {
    const cache = await ResultCache.load(cacheFilePath);
    const result = makeResult('quality', 80);
    cache.set(makeAspectId('quality'), makeKey('hash-1', 'config-1'), result, 1000);
    expect(cache.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).toEqual({
      result,
      cachedAtMs: 1000,
    });
  });

  it('misses when the file-set hash differs', async () => {
    const cache = await ResultCache.load(cacheFilePath);
    cache.set(makeAspectId('quality'), makeKey('hash-1', 'config-1'), makeResult('quality', 80));
    expect(cache.get(makeAspectId('quality'), makeKey('hash-2', 'config-1'))).toBeUndefined();
  });

  it('misses when the config hash differs', async () => {
    const cache = await ResultCache.load(cacheFilePath);
    cache.set(makeAspectId('quality'), makeKey('hash-1', 'config-1'), makeResult('quality', 80));
    expect(cache.get(makeAspectId('quality'), makeKey('hash-1', 'config-2'))).toBeUndefined();
  });

  it('misses when the extra cache inputs differ', async () => {
    const cache = await ResultCache.load(cacheFilePath);
    cache.set(
      makeAspectId('quality'),
      makeKey('hash-1', 'config-1', 'head-a'),
      makeResult('q', 80),
    );
    expect(
      cache.get(makeAspectId('quality'), makeKey('hash-1', 'config-1', 'head-b')),
    ).toBeUndefined();
  });

  it('misses once the entry is older than the given maximum age', async () => {
    const cache = await ResultCache.load(cacheFilePath);
    cache.set(makeAspectId('npm-audit'), makeKey('hash-1', 'config-1'), makeResult('n', 90), 0);

    expect(
      cache.get(makeAspectId('npm-audit'), makeKey('hash-1', 'config-1'), 1000, 1000),
    ).toBeDefined();
    expect(
      cache.get(makeAspectId('npm-audit'), makeKey('hash-1', 'config-1'), 1000, 1001),
    ).toBeUndefined();
    // Without a maximum age the entry never expires.
    expect(
      cache.get(makeAspectId('npm-audit'), makeKey('hash-1', 'config-1'), undefined, 10_000_000),
    ).toBeDefined();
  });

  it('ignores entries written by another tool version', async () => {
    const oldVersionCache = await ResultCache.load(cacheFilePath, '1.0.0');
    oldVersionCache.set(
      makeAspectId('quality'),
      makeKey('hash-1', 'config-1'),
      makeResult('q', 80),
    );
    await oldVersionCache.save();

    const sameVersion = await ResultCache.load(cacheFilePath, '1.0.0');
    expect(sameVersion.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).toBeDefined();
    const newVersion = await ResultCache.load(cacheFilePath, '1.1.0');
    expect(newVersion.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).toBeUndefined();
  });

  it('persists entries to disk and reloads them in a new instance', async () => {
    const cache = await ResultCache.load(cacheFilePath);
    const result = makeResult('quality', 80);
    cache.set(makeAspectId('quality'), makeKey('hash-1', 'config-1'), result);
    await cache.save();

    const reloaded = await ResultCache.load(cacheFilePath);
    expect(reloaded.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))?.result).toEqual(
      result,
    );
  });

  it('does not write a cache file when nothing was set', async () => {
    const cache = await ResultCache.load(cacheFilePath);
    await cache.save();
    await expect(fs.access(cacheFilePath)).rejects.toThrow();
  });

  it('starts fresh when the cache file is corrupt', async () => {
    await fs.writeFile(cacheFilePath, '{ not valid json', 'utf8');
    const cache = await ResultCache.load(cacheFilePath);
    expect(cache.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).toBeUndefined();
  });

  it('skips a malformed entry (e.g. null) instead of throwing on get()', async () => {
    await fs.writeFile(cacheFilePath, JSON.stringify({ entries: { quality: null } }), 'utf8');
    const cache = await ResultCache.load(cacheFilePath);
    expect(() => cache.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).not.toThrow();
    expect(cache.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).toBeUndefined();
  });

  it('ignores an entry written with an older schema version', async () => {
    await fs.writeFile(
      cacheFilePath,
      JSON.stringify({
        entries: {
          quality: {
            schemaVersion: 1,
            fileSetHash: 'hash-1',
            configHash: 'config-1',
            result: makeResult('quality', 0),
          },
        },
      }),
      'utf8',
    );
    const cache = await ResultCache.load(cacheFilePath);
    expect(cache.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).toBeUndefined();
  });

  it('skips an entry missing required fields', async () => {
    await fs.writeFile(
      cacheFilePath,
      JSON.stringify({ entries: { quality: { schemaVersion: 1 } } }),
      'utf8',
    );
    const cache = await ResultCache.load(cacheFilePath);
    expect(cache.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).toBeUndefined();
  });

  it('creates missing parent directories when saving', async () => {
    const nestedPath = path.join(testDirectory, 'nested', 'dir', 'cache.json');
    const cache = await ResultCache.load(nestedPath);
    cache.set(makeAspectId('quality'), makeKey('hash-1', 'config-1'), makeResult('quality', 80));
    await cache.save();

    const reloaded = await ResultCache.load(nestedPath);
    expect(reloaded.get(makeAspectId('quality'), makeKey('hash-1', 'config-1'))).toBeDefined();
  });

  it('warns instead of throwing when the write fails', async () => {
    // A cache path nested under a file (not a directory) can never be created.
    const blockingFile = path.join(testDirectory, 'blocking-file');
    await fs.writeFile(blockingFile, '', 'utf8');
    const unwritablePath = path.join(blockingFile, 'cache.json');

    const cache = await ResultCache.load(unwritablePath);
    cache.set(makeAspectId('quality'), makeKey('hash-1', 'config-1'), makeResult('quality', 80));

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(cache.save()).resolves.toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to write aspect result cache'),
      expect.anything(),
    );
  });

  it('does not rewrite the file on a second save() with no new changes', async () => {
    const cache = await ResultCache.load(cacheFilePath);
    cache.set(makeAspectId('quality'), makeKey('hash-1', 'config-1'), makeResult('quality', 80));
    await cache.save();

    const writeSpy = vi.spyOn(fs, 'writeFile');
    await cache.save();
    expect(writeSpy).not.toHaveBeenCalled();
  });
});
