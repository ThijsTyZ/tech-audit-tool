import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resolveConfigFileReader } from './configSource';
import { loadConfiguredPlugins } from './plugins';
import { loadBaselineFingerprints } from '../core/Baseline';
import { loadConfig } from '../core/ConfigLoader';
import { loadFalsePositives } from '../core/FalsePositives';
import { createTestRepository, type TestRepository } from '../testUtils/gitRepository';

const baseConfig = {
  extends: './policies/org.json',
  gate: { budget: { overall: 10 } },
  ignore: ['legacy/**'],
};
const loosenedConfig = {
  extends: './policies/org.json',
  gate: { budget: { overall: 100_000 } },
  ignore: ['**'],
};

describe('resolveConfigFileReader', () => {
  let repository: TestRepository;

  beforeEach(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    repository = await createTestRepository('config-source-');
    await repository.commit(
      {
        '.techauditrc.json': JSON.stringify(baseConfig),
        'policies/org.json': JSON.stringify({ gate: { minConfidence: 'high' } }),
        '.techauditrc.baseline.json': JSON.stringify({ version: 1, fingerprints: ['base-issue'] }),
        'src/app.ts': 'export const app = 1;\n',
      },
      'base',
    );
    await repository.git('checkout', '--quiet', '-b', 'feature');
    // The PR loosens every gate input: config, extended policy, baseline and false positives.
    await repository.commit(
      {
        '.techauditrc.json': JSON.stringify(loosenedConfig),
        'policies/org.json': JSON.stringify({ gate: { minConfidence: 'low' } }),
        '.techauditrc.baseline.json': JSON.stringify({
          version: 1,
          fingerprints: ['base-issue', 'new-issue'],
        }),
        '.techauditrc.falsepositives.json': JSON.stringify({
          version: 1,
          entries: [{ fingerprint: 'new-issue', reason: 'x', markedBy: 'author', markedAt: 'now' }],
        }),
      },
      'loosen the gate',
    );
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await repository.remove();
  });

  it('gates a PR with the base configuration, extends policies, baseline and false positives', async () => {
    const read = await resolveConfigFileReader(repository.directory, { pullRequestBase: 'main' });

    const config = await loadConfig(repository.directory, undefined, read);

    expect(config.gate?.budget?.overall).toBe(10);
    expect(config.ignore).toEqual(['legacy/**']);
    expect(config.gate?.minConfidence).toBe('high');
    expect([
      ...((await loadBaselineFingerprints(repository.directory, undefined, read)) ?? []),
    ]).toEqual(['base-issue']);
    expect(await loadFalsePositives(repository.directory, undefined, read)).toBeUndefined();
  });

  it("uses the PR's own configuration with --config-from-head", async () => {
    const read = await resolveConfigFileReader(repository.directory, {
      pullRequestBase: 'main',
      configFromHead: true,
    });

    const config = await loadConfig(repository.directory, undefined, read);

    expect(config.gate?.budget?.overall).toBe(100_000);
    expect(config.ignore).toEqual(['**']);
  });

  it('reads the working tree outside a PR review', async () => {
    const read = await resolveConfigFileReader(path.join(repository.directory), {});

    const config = await loadConfig(repository.directory, undefined, read);

    expect(config.gate?.budget?.overall).toBe(100_000);
  });

  it('falls back to the PR head, with a warning, when the base ref does not resolve', async () => {
    const read = await resolveConfigFileReader(repository.directory, {
      pullRequestBase: 'no-such-branch',
    });

    const config = await loadConfig(repository.directory, undefined, read);

    expect(config.gate?.budget?.overall).toBe(100_000);
    expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('did not resolve'));
  });

  it('keeps plugins out of a PR review unless --allow-plugins is passed', async () => {
    const pluginRepository = await createTestRepository('config-source-plugins-');
    try {
      const pluginPath = path.resolve(__dirname, '../../examples/plugin-example');
      await pluginRepository.commit(
        { '.techauditrc.json': JSON.stringify({ plugins: [pluginPath] }) },
        'configure a plugin',
      );
      await pluginRepository.git('checkout', '--quiet', '-b', 'feature');
      await pluginRepository.commit({ 'src/app.ts': 'export const app = 2;\n' }, 'change');

      const withoutOptIn = await loadConfiguredPlugins(pluginRepository.directory, {
        pullRequestBase: 'main',
      });
      const withOptIn = await loadConfiguredPlugins(pluginRepository.directory, {
        pullRequestBase: 'main',
        allowPlugins: true,
      });

      expect(withoutOptIn.aspects).toEqual([]);
      expect(console.warn).toHaveBeenCalledWith(expect.stringContaining('Plugins not loaded'));
      expect(withOptIn.aspects).toHaveLength(2);
      expect(console.log).toHaveBeenCalledWith(expect.stringContaining('Loading plugins:'));
    } finally {
      await pluginRepository.remove();
    }
  });

  it('does not load plugins a PR adds to its own configuration, even with --allow-plugins', async () => {
    await repository.commit(
      {
        '.techauditrc.json': JSON.stringify({
          plugins: [path.resolve(__dirname, '../../examples/plugin-example')],
        }),
      },
      'add a plugin',
    );

    const result = await loadConfiguredPlugins(repository.directory, {
      pullRequestBase: 'main',
      allowPlugins: true,
    });

    expect(result.aspects).toEqual([]);
  });

  it('takes the plugin list from the base also with --config-from-head', async () => {
    await repository.commit(
      {
        '.techauditrc.json': JSON.stringify({
          plugins: [path.resolve(__dirname, '../../examples/plugin-example')],
        }),
      },
      'add a plugin',
    );

    const result = await loadConfiguredPlugins(repository.directory, {
      pullRequestBase: 'main',
      allowPlugins: true,
      configFromHead: true,
    });

    expect(result.aspects).toEqual([]);
  });
});
