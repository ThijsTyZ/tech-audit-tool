import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { countedSourceFiles, DuplicationAspect, selectScanPaths } from './DuplicationAspect';
import { createFakeAuditContext, exited, failedToRun } from '../../testUtils/fakeAuditContext';
import { type AuditContext, type CommandResult } from '../../types';

interface CloneFixture {
  readonly firstFile: string;
  readonly secondFile: string;
  readonly lines: number;
}

describe('DuplicationAspect', () => {
  const aspect = new DuplicationAspect();
  const temporaryDirectories: Array<string> = [];

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  const toJscpdReport = (clones: ReadonlyArray<CloneFixture>): string =>
    JSON.stringify({
      duplicates: clones.map((clone) => ({
        firstFile: {
          name: clone.firstFile,
          startLoc: { line: 1, column: 1 },
          endLoc: { line: clone.lines, column: 1 },
        },
        secondFile: {
          name: clone.secondFile,
          startLoc: { line: 10, column: 1 },
          endLoc: { line: 10 + clone.lines, column: 1 },
        },
        format: 'typescript',
        fragment: '',
        lines: clone.lines,
      })),
      statistics: { duplications: clones.length, total: { lines: 1000, sources: 10, size: 1 } },
    });

  /**
   * Builds a context whose runCommand plays the role of jscpd: it writes the given report
   * to the `--output` directory and then exits with 1, like jscpd does when it finds
   * duplicates. Pass `undefined` to simulate jscpd writing nothing.
   */
  const createContext = async (
    report: string | undefined,
    outcome: CommandResult = exited(1),
    files: ReadonlyArray<string> = ['src/a.ts', 'src/b.ts', 'src/c.ts', 'src/d.ts'],
  ): Promise<AuditContext> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'duplication-aspect-'));
    temporaryDirectories.push(projectRoot);
    return createFakeAuditContext({
      projectRoot,
      files,
      commands: async (_command, commandArguments) => {
        const outputDirectory = commandArguments[commandArguments.indexOf('--output') + 1];
        if (outputDirectory !== undefined && report !== undefined) {
          await fs.mkdir(outputDirectory, { recursive: true });
          await fs.writeFile(path.join(outputDirectory, 'jscpd-report.json'), report);
        }
        return outcome;
      },
    });
  };

  it('reports each detected clone, writing the jscpd report outside the project', async () => {
    const context = await createContext(
      toJscpdReport([
        { firstFile: 'src/a.ts', secondFile: 'src/b.ts', lines: 25 },
        { firstFile: 'src/c.ts', secondFile: 'src/d.ts', lines: 40 },
      ]),
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(2);
    expect(result.issues[0]).toMatchObject({
      severity: 'medium',
      message: 'Found 25 lines of duplicated code.',
      filePath: 'src/a.ts',
    });
    expect(result.issues[0]?.details).toContain('src/b.ts:10-35');
    expect(result.score).toBe(96);
    expect(await fs.readdir(context.projectRoot)).toEqual([]);
  });

  it('runs the jscpd bundled with tech-audit with Node.js, not npx, and removes its output', async () => {
    let outputDirectory: string | undefined;
    const context = createFakeAuditContext({
      files: ['app/a.ts', 'lib/b.js', 'index.ts', 'README.md'],
      commands: async (command, commandArguments) => {
        expect(command).toBe(process.execPath);
        expect(commandArguments[0]).toMatch(/[/\\]node_modules[/\\]jscpd[/\\]bin[/\\]jscpd$/u);
        expect(commandArguments.slice(1, 4)).toEqual(['app', 'index.ts', 'lib']);
        expect(commandArguments).toContain('--gitignore');
        outputDirectory = commandArguments[commandArguments.indexOf('--output') + 1];
        if (outputDirectory !== undefined) {
          await fs.writeFile(path.join(outputDirectory, 'jscpd-report.json'), toJscpdReport([]));
        }
        return exited(0);
      },
    });

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(outputDirectory?.startsWith(os.tmpdir())).toBe(true);
    await expect(fs.access(outputDirectory ?? '')).rejects.toThrow();
  });

  it('does not run jscpd when the project has no JavaScript or TypeScript sources', async () => {
    let hasRun = false;
    const context = createFakeAuditContext({
      files: ['README.md', 'styles/main.css'],
      commands: () => {
        hasRun = true;
        return undefined;
      },
    });

    const result = await aspect.run(context);

    expect(hasRun).toBe(false);
    expect(result.score).toBe(100);
    expect(result.issues).toEqual([]);
  });

  it('ignores clones that originate from node_modules', async () => {
    const context = await createContext(
      toJscpdReport([
        { firstFile: 'node_modules/lib/index.js', secondFile: 'src/vendor.js', lines: 30 },
      ]),
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });

  it('does not count clones in files the audit excludes, though jscpd scanned their directory', async () => {
    const context = await createContext(
      toJscpdReport([
        { firstFile: 'packages/web/index.ts', secondFile: 'packages/generated/api.ts', lines: 30 },
        { firstFile: 'packages/web/index.ts', secondFile: 'packages/web/copy.ts', lines: 25 },
      ]),
      exited(1),
      ['packages/web/index.ts', 'packages/web/copy.ts'],
    );

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.details).toContain('packages/web/copy.ts');
  });

  it('matches absolute and ./-prefixed report paths to the audited files', async () => {
    const projectRoot = path.join(os.tmpdir(), 'duplication-paths');
    const context = createFakeAuditContext({
      projectRoot,
      files: ['src/a.ts', 'src/b.ts'],
      commands: async (_command, commandArguments) => {
        const outputDirectory = commandArguments[commandArguments.indexOf('--output') + 1] ?? '';
        await fs.writeFile(
          path.join(outputDirectory, 'jscpd-report.json'),
          toJscpdReport([
            {
              firstFile: path.join(projectRoot, 'src', 'a.ts'),
              secondFile: './src/b.ts',
              lines: 25,
            },
          ]),
        );
        return exited(1);
      },
    });

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.filePath).toBe('src/a.ts');
    expect(result.issues[0]?.details).toContain('src/b.ts:10-35');
  });

  it('returns a perfect score when no duplication is found', async () => {
    const context = await createContext(toJscpdReport([]));

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toBe('No significant code duplication found.');
  });

  it('returns a failed result when jscpd writes no report', async () => {
    const context = await createContext(undefined);

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.issues[0]?.severity).toBe('critical');
    expect(result.details).toContain('Failed to read/parse jscpd report');
  });

  it('returns a failed result that says why when jscpd cannot start', async () => {
    const context = await createContext(undefined, failedToRun('spawn npx ENOENT'));

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.details).toBe('Could not run jscpd: spawn npx ENOENT');
  });

  describe('countedSourceFiles', () => {
    it('keeps the audited JavaScript and TypeScript sources, without tests', () => {
      expect([
        ...countedSourceFiles([
          'src/a.ts',
          'src/a.test.ts',
          'src/b.spec.tsx',
          'README.md',
          String.raw`lib\c.js`,
        ]),
      ]).toEqual(['src/a.ts', 'lib/c.js']);
    });
  });

  describe('selectScanPaths', () => {
    it('scans every top-level directory and root file that holds sources', () => {
      expect(
        selectScanPaths([
          'packages/core/src/index.ts',
          'packages/ui/Button.tsx',
          'app/page.jsx',
          'server.mjs',
          'docs/guide.md',
        ]),
      ).toEqual(['app', 'packages', 'server.mjs']);
    });
  });
});
