import fs from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { bundledToolInvocation, findPackageBin, projectToolInvocation } from './toolBinaries';
import { createTemporaryProject, installFakePackage } from '../testUtils/fakeInstalledPackage';

describe('toolBinaries', () => {
  const temporaryDirectories: Array<string> = [];

  const createDirectory = async (): Promise<string> => {
    const directory = await createTemporaryProject('tool-binaries-');
    temporaryDirectories.push(directory);
    return directory;
  };

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  describe('findPackageBin', () => {
    it("finds the bin in the start directory's node_modules", async () => {
      const root = await createDirectory();
      const binPath = await installFakePackage(root, 'typescript', 'tsc');

      expect(findPackageBin('typescript', 'tsc', root)).toBe(binPath);
    });

    it('finds a package hoisted to a parent directory, like a workspace install', async () => {
      const root = await createDirectory();
      const binPath = await installFakePackage(root, 'eslint', 'eslint');
      const workspace = path.join(root, 'packages', 'web');
      await fs.mkdir(workspace, { recursive: true });

      expect(findPackageBin('eslint', 'eslint', workspace)).toBe(binPath);
    });

    it('supports a bin given as a single string', async () => {
      const root = await createDirectory();
      const packageDirectory = path.join(root, 'node_modules', 'single-bin');
      await fs.mkdir(packageDirectory, { recursive: true });
      await fs.writeFile(
        path.join(packageDirectory, 'package.json'),
        JSON.stringify({ bin: 'cli.js' }),
      );
      await fs.writeFile(path.join(packageDirectory, 'cli.js'), '');

      expect(findPackageBin('single-bin', 'single-bin', root)).toBe(
        path.join(packageDirectory, 'cli.js'),
      );
    });

    it('returns undefined when the package, the bin entry or the bin file is missing', async () => {
      const root = await createDirectory();
      const packageDirectory = path.join(root, 'node_modules', 'no-bin-file');
      await fs.mkdir(packageDirectory, { recursive: true });
      await fs.writeFile(
        path.join(packageDirectory, 'package.json'),
        JSON.stringify({ bin: { tool: './missing.js' } }),
      );

      expect(findPackageBin('not-installed', 'tool', root)).toBeUndefined();
      expect(findPackageBin('no-bin-file', 'other', root)).toBeUndefined();
      expect(findPackageBin('no-bin-file', 'tool', root)).toBeUndefined();
    });
  });

  describe('projectToolInvocation', () => {
    it('runs the project tool with the current Node.js binary', async () => {
      const root = await createDirectory();
      const binPath = await installFakePackage(root, 'typescript', 'tsc');

      expect(projectToolInvocation(root, 'typescript', 'tsc', ['--noEmit'])).toEqual({
        command: process.execPath,
        commandArguments: [binPath, '--noEmit'],
      });
    });

    it('returns undefined instead of falling back to a download when the tool is missing', async () => {
      const root = await createDirectory();

      expect(projectToolInvocation(root, 'typescript', 'tsc', ['--noEmit'])).toBeUndefined();
    });
  });

  describe('bundledToolInvocation', () => {
    it("resolves jscpd from tech-audit's own installation", () => {
      const invocation = bundledToolInvocation('jscpd', 'jscpd', ['--version']);

      expect(invocation.command).toBe(process.execPath);
      expect(invocation.commandArguments[0]).toMatch(/node_modules[/\\]jscpd[/\\]bin[/\\]jscpd$/u);
      expect(invocation.commandArguments.slice(1)).toEqual(['--version']);
    });

    it('throws when the package is not part of the installation', () => {
      expect(() => bundledToolInvocation('tech-audit-no-such-package', 'tool', [])).toThrow(
        'reinstall tech-audit',
      );
    });
  });
});
