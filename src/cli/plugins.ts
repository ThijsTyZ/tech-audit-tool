import chalk from 'chalk';

import { type AspectMetadata } from '../config/aspects';
import { loadConfig } from '../core/ConfigLoader';
import { loadPluginAspects, type PluginLoadResult } from '../core/PluginLoader';

/**
 * Loads the plugins configured in the root `.techauditrc.json` and warns about the ones that
 * failed. The failures still have to run with the selected aspects so the audit reports them.
 */
export async function loadConfiguredPlugins(
  rootDirectory: string,
  builtInAspects: ReadonlyArray<AspectMetadata>,
): Promise<PluginLoadResult> {
  const config = await loadConfig(rootDirectory);
  const result = loadPluginAspects(rootDirectory, config.plugins ?? [], builtInAspects);
  if (result.aspects.length > 0) {
    console.log(chalk.blue(`Loaded ${result.aspects.length.toString()} plugin aspect(s).`));
  }
  for (const error of result.errors) {
    const aspect = error.aspectId === undefined ? '' : ` (aspect "${error.aspectId}")`;
    console.warn(chalk.yellow(`Warning: plugin "${error.plugin}"${aspect}: ${error.message}`));
  }
  return result;
}
