import { execFileSync } from 'node:child_process';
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

function installedYarnMajorVersion(): number | undefined {
  try {
    const version = execFileSync('yarn', ['--version'], {
      cwd: os.tmpdir(),
      encoding: 'utf8',
      env: { ...process.env, YARN_IGNORE_PATH: '1' },
    });
    return Number.parseInt(version.split('.', 1)[0] ?? '', 10);
  } catch {
    return undefined;
  }
}

const yarnMajorVersion = installedYarnMajorVersion();

/** Writes `marker` in the package directory when its postinstall runs. */
function postinstallScript(marker: string): string {
  return `node -e "require('fs').writeFileSync('${marker}', '')"`;
}

describe.runIf(yarnMajorVersion !== undefined)('installDependencies with a real yarn', () => {
  let directory: string;

  beforeEach(async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    directory = await fs.mkdtemp(path.join(os.tmpdir(), 'tech-audit-yarn-'));
    await fs.mkdir(path.join(directory, 'packages', 'workspace'), { recursive: true });
    await fs.writeFile(
      path.join(directory, 'package.json'),
      JSON.stringify({
        name: 'yarn-fixture',
        private: true,
        workspaces: ['packages/*'],
        scripts: { postinstall: postinstallScript('root-ran') },
      }),
    );
    await fs.writeFile(
      path.join(directory, 'packages', 'workspace', 'package.json'),
      JSON.stringify({
        name: 'workspace',
        version: '1.0.0',
        scripts: { postinstall: postinstallScript('workspace-ran') },
      }),
    );
    // Also for Yarn Classic: a .yarnrc.yml must not change how scripts are disabled.
    await fs.writeFile(path.join(directory, '.yarnrc.yml'), 'nodeLinker: node-modules\n');
    await fs.writeFile(path.join(directory, 'yarn.lock'), '');
    if ((yarnMajorVersion ?? 1) >= 2) {
      // Berry rewrites an empty lockfile; create it first so --frozen-lockfile accepts it.
      // Yarn 2 has no --mode; both flags skip the build step, so no marker is written here.
      const skipBuildArgument =
        (yarnMajorVersion ?? 2) >= 3 ? '--mode=skip-build' : '--skip-builds';
      execFileSync('yarn', ['install', skipBuildArgument], {
        cwd: directory,
        env: { ...process.env, YARN_IGNORE_PATH: '1', YARN_ENABLE_SCRIPTS: 'false' },
        stdio: 'ignore',
      });
    }
  }, 60_000);

  afterEach(async () => {
    vi.restoreAllMocks();
    await fs.rm(directory, { recursive: true, force: true });
  });

  it('runs neither root nor workspace postinstall scripts by default', async () => {
    await installDependencies(directory);

    expect(await exists(path.join(directory, 'root-ran'))).toBe(false);
    expect(await exists(path.join(directory, 'packages', 'workspace', 'workspace-ran'))).toBe(
      false,
    );
  }, 60_000);

  it('runs them with shouldAllowInstallScripts', async () => {
    await installDependencies(directory, { shouldAllowInstallScripts: true });

    expect(await exists(path.join(directory, 'root-ran'))).toBe(true);
    expect(await exists(path.join(directory, 'packages', 'workspace', 'workspace-ran'))).toBe(true);
  }, 60_000);
});
