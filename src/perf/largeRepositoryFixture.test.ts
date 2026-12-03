import fastGlob from 'fast-glob';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  generateLargeRepository,
  sourceFileContent,
  sourceFilePath,
} from './largeRepositoryFixture';

describe('generateLargeRepository', () => {
  let root: string;

  beforeEach(async () => {
    root = await mkdtemp(path.join(os.tmpdir(), 'large-repo-fixture-'));
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('writes the project files and the requested number of source files', async () => {
    await generateLargeRepository(root, { fileCount: 120, filesPerDirectory: 10 });

    const files = await fastGlob('**/*', { cwd: root });
    expect(files).toEqual(expect.arrayContaining(['package.json', 'tsconfig.json']));
    expect(files.filter((file) => file.startsWith('src/m'))).toHaveLength(120);
    expect(await readFile(path.join(root, sourceFilePath(7, 10)), 'utf8')).toBe(
      sourceFileContent(7),
    );
  });

  it('spreads files over nested directories and mixes .ts and .tsx', () => {
    expect(sourceFilePath(0, 50)).toBe('src/m0/f0/feature0/file0.tsx');
    expect(sourceFilePath(1, 50)).toBe('src/m0/f0/feature0/file1.ts');
    expect(sourceFilePath(50 * 123, 50)).toBe('src/m1/f2/feature3/file6150.tsx');
  });

  it('adds a to-do comment and a cast to some files', () => {
    expect(sourceFileContent(77)).toContain('// TODO');
    expect(sourceFileContent(77)).toContain('as unknown as Item');
    expect(sourceFileContent(1)).not.toContain('// TODO');
  });
});
