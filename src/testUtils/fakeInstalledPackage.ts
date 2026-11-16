import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

/** Creates an empty temporary project directory; the test removes it when it is done. */
export async function createTemporaryProject(prefix = 'tech-audit-project-'): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

/**
 * Installs a stand-in for an npm package with one bin script in `<directory>/node_modules`, like
 * `npm install` would, and returns the absolute path of the bin script.
 */
export async function installFakePackage(
  directory: string,
  packageName: string,
  binName: string,
): Promise<string> {
  const packageDirectory = path.join(directory, 'node_modules', packageName);
  await fs.mkdir(path.join(packageDirectory, 'bin'), { recursive: true });
  await fs.writeFile(
    path.join(packageDirectory, 'package.json'),
    JSON.stringify({ name: packageName, version: '1.0.0', bin: { [binName]: `./bin/${binName}` } }),
  );
  const binPath = path.join(packageDirectory, 'bin', binName);
  await fs.writeFile(binPath, '#!/usr/bin/env node\n');
  return binPath;
}
