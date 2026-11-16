import fs from 'node:fs';
import path from 'node:path';

/** A command line that runs a Node.js tool: the command and its arguments, without a shell. */
export interface ToolInvocation {
  readonly command: string;
  readonly commandArguments: ReadonlyArray<string>;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null;
}

/** The absolute path of `binName` in the package at `packageDirectory`, if it is installed there. */
function readBinPath(packageDirectory: string, binName: string): string | undefined {
  try {
    const manifest: unknown = JSON.parse(
      // eslint-disable-next-line unicorn/prefer-json-parse-buffer -- JSON.parse takes a string
      fs.readFileSync(path.join(packageDirectory, 'package.json'), 'utf8'),
    );
    if (!isRecord(manifest)) return undefined;
    const { bin } = manifest;
    const relativeBinPath = isRecord(bin) ? bin[binName] : bin;
    if (typeof relativeBinPath !== 'string') return undefined;
    const binPath = path.resolve(packageDirectory, relativeBinPath);
    return fs.existsSync(binPath) ? binPath : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Finds the `binName` script of `packageName` the way Node.js resolves packages: in
 * `node_modules` of `startDirectory`, then of each parent directory (hoisted workspace installs).
 * Never downloads anything; undefined when the package is not installed.
 */
export function findPackageBin(
  packageName: string,
  binName: string,
  startDirectory: string,
): string | undefined {
  let directory = path.resolve(startDirectory);
  for (;;) {
    const binPath = readBinPath(path.join(directory, 'node_modules', packageName), binName);
    if (binPath !== undefined) return binPath;
    const parentDirectory = path.dirname(directory);
    if (parentDirectory === directory) return undefined;
    directory = parentDirectory;
  }
}

/**
 * Runs a Node.js script with the Node.js binary that runs tech-audit, so no shell, PATH lookup
 * or `npx` (which may download a package) is involved.
 */
function nodeInvocation(
  scriptPath: string,
  commandArguments: ReadonlyArray<string>,
): ToolInvocation {
  return { command: process.execPath, commandArguments: [scriptPath, ...commandArguments] };
}

/**
 * A tool tech-audit itself depends on (such as jscpd), from tech-audit's own installation, so
 * the version is the one tech-audit was tested with. Throws when the installation lacks it.
 */
export function bundledToolInvocation(
  packageName: string,
  binName: string,
  commandArguments: ReadonlyArray<string>,
): ToolInvocation {
  const binPath = findPackageBin(packageName, binName, __dirname);
  if (binPath === undefined) {
    throw new Error(
      `The ${packageName} package that tech-audit depends on is not installed; reinstall tech-audit.`,
    );
  }
  return nodeInvocation(binPath, commandArguments);
}

/**
 * A tool the audited project brings itself (its own TypeScript or ESLint version, which its
 * config is written for), from the project's `node_modules` or a parent's. Undefined when the
 * project does not have it installed.
 */
export function projectToolInvocation(
  projectRoot: string,
  packageName: string,
  binName: string,
  commandArguments: ReadonlyArray<string>,
): ToolInvocation | undefined {
  const binPath = findPackageBin(packageName, binName, projectRoot);
  return binPath === undefined ? undefined : nodeInvocation(binPath, commandArguments);
}
