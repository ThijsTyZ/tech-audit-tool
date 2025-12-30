import fs from 'node:fs/promises';
import path from 'node:path';

import { type AuditConfig } from '../types';

export class ConfigLoader {
  private static readonly configFiles = ['.techauditrc.json'];

  public async loadConfig(projectRoot: string): Promise<AuditConfig> {
    for (const configFile of ConfigLoader.configFiles) {
      const configPath = path.join(projectRoot, configFile);
      try {
        await fs.access(configPath);
        const content = await fs.readFile(configPath);
        // Simple JSON parse for now. Could add validation later.
        const config = JSON.parse(content.toString()) as AuditConfig;
        return config;
      } catch (error) {
        // If file doesn't exist, ignore. If parse error, log warning.
        if ((error as { code?: string }).code !== 'ENOENT') {
          console.warn(`Warning: Failed to parse configuration file at ${configPath}:`, error);
        }
      }
    }

    // Return empty config if no file found
    return {};
  }
}
