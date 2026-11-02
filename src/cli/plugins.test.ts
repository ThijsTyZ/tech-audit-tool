import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { loadConfiguredPlugins } from './plugins';
import { getAvailableAspects } from '../config/aspects';

describe('loadConfiguredPlugins', () => {
  let rootDirectory: string;

  beforeEach(async () => {
    rootDirectory = await mkdtemp(path.join(os.tmpdir(), 'cli-plugins-'));
  });

  afterEach(async () => {
    await rm(rootDirectory, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('loads nothing without a plugins config', async () => {
    const result = await loadConfiguredPlugins(rootDirectory, getAvailableAspects());

    expect(result).toEqual({ aspects: [], failures: [], errors: [] });
  });

  it('loads configured plugins and warns about the broken ones', async () => {
    await writeFile(
      path.join(rootDirectory, '.techauditrc.json'),
      JSON.stringify({
        plugins: [path.resolve(__dirname, '../../examples/plugin-example'), './missing.js'],
      }),
    );
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const result = await loadConfiguredPlugins(rootDirectory, getAvailableAspects());

    expect(result.aspects).toHaveLength(2);
    expect(result.failures.map((failure) => failure.id)).toEqual(['plugin:./missing.js']);
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Loaded 2 plugin aspect(s)'));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('plugin "./missing.js"'));
  });
});
