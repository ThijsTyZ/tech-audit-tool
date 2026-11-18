import chalk from 'chalk';

import { type ConfigSourceOptions, resolveConfigFileReader } from './configSource';
import { type CliOptions } from './options';
import { loadConfig } from '../core/ConfigLoader';
import { loadPluginAspects, type PluginLoadResult } from '../core/PluginLoader';

/** The options that decide whether and from which configuration plugins are loaded. */
export type PluginLoadOptions = ConfigSourceOptions & Pick<CliOptions, 'allowPlugins'>;

const noPlugins: PluginLoadResult = { aspects: [], failures: [], errors: [] };

/**
 * Loads the plugins configured in the root `.techauditrc.json` and warns about the ones that
 * failed. The failures still have to run with the selected aspects so the audit reports them.
 *
 * A plugin is JavaScript that runs with the reviewer's tokens and AI keys, so a PR review loads
 * plugins only with `--allow-plugins`: the PR's code, and on a fork the PR's whole checkout, is
 * not trusted. The plugin list then always comes from the base configuration, also with
 * `--config-from-head`: that flag selects the gate configuration, not which code runs.
 */
export async function loadConfiguredPlugins(
  rootDirectory: string,
  options: PluginLoadOptions = {},
): Promise<PluginLoadResult> {
  const config = await loadConfig(
    rootDirectory,
    undefined,
    await resolveConfigFileReader(rootDirectory, { ...options, configFromHead: false }),
  );
  const specifiers = config.plugins ?? [];
  if (specifiers.length === 0) return noPlugins;

  const isPullRequestReview =
    options.pullRequestBase !== undefined && options.pullRequestBase !== '';
  if (isPullRequestReview && options.allowPlugins !== true) {
    console.warn(
      chalk.yellow(
        `Plugins not loaded for this PR review: ${specifiers.join(', ')}. Plugins run code from the checkout under review; pass --allow-plugins only for PRs you trust.`,
      ),
    );
    return noPlugins;
  }

  console.log(chalk.blue(`Loading plugins: ${specifiers.join(', ')}`));
  const result = loadPluginAspects(rootDirectory, specifiers);
  if (result.aspects.length > 0) {
    console.log(chalk.blue(`Loaded ${result.aspects.length.toString()} plugin aspect(s).`));
  }
  for (const error of result.errors) {
    const aspect = error.aspectId === undefined ? '' : ` (aspect "${error.aspectId}")`;
    console.warn(chalk.yellow(`Warning: plugin "${error.plugin}"${aspect}: ${error.message}`));
  }
  return result;
}
