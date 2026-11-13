import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { DuplicationAspect } from './DuplicationAspect';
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
  ): Promise<AuditContext> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'duplication-aspect-'));
    temporaryDirectories.push(projectRoot);
    return createFakeAuditContext({
      projectRoot,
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

  it('reports each detected clone and removes the jscpd output directory', async () => {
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
    await expect(fs.access(path.join(context.projectRoot, '.jscpd-output'))).rejects.toThrow();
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
});
