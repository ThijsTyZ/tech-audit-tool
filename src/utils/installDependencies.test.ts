import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installDependencies } from './repoCloner';

/** A package whose postinstall writes a marker file and records whether it saw a secret. */
const packageWithPostinstall = {
  name: 'postinstall-fixture',
  version: '1.0.0',
  private: true,
  scripts: {
    postinstall:
      "node -e \"require('fs').writeFileSync('postinstall-ran', String(process.env.ANTHROPIC_API_KEY))\"",
  },
};

async function exists(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

describe('installDependencies with a real npm', () => {
  let directory: string;

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // No registry traffic: the fixture has no dependencies.
    vi.stubEnv('npm_config_audit', 'false');
    vi.stubEnv('npm_config_fund', 'false');
    vi.stubEnv('npm_config_update_notifier', 'false');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-secret');
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tech-audit-install-'));
    await fs.writeFile(
      path.join(directory, 'package.json'),
      JSON.stringify(packageWithPostinstall, undefined, 2),
    );
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('does not run a postinstall script by default', async () => {
    await installDependencies(directory);

    expect(await exists(path.join(directory, 'postinstall-ran'))).toBe(false);
  }, 60_000);

  it('runs it with shouldAllowInstallScripts, still without the tool secrets', async () => {
    await installDependencies(directory, { shouldAllowInstallScripts: true });

    expect(await fs.readFile(path.join(directory, 'postinstall-ran'), 'utf8')).toBe('undefined');
  }, 60_000);
});
