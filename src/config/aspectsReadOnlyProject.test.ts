import fs from 'node:fs/promises';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { getAvailableAspects } from './aspects';
import { FileSystemAuditContext } from '../core/AuditContext';
import { AuditRunner } from '../core/AuditRunner';
import { createTemporaryProject } from '../testUtils/fakeInstalledPackage';
import { type AspectId, type AuditResult } from '../types';

/**
 * Aspects whose job is to write a file into the project when asked to: the SBOM and the bundle
 * baseline. Both write to a configurable path; everything else must leave the project as it was.
 */
const artifactWritingAspectIds = new Set(['bundle-budget', 'sbom']);

/** A block long enough for jscpd's 20-line minimum, repeated in two files outside `src/`. */
const duplicatedBlock = Array.from(
  { length: 30 },
  (_, index) =>
    `  const value${index.toString()} = input.items[${index.toString()}] * ${(index + 2).toString()};`,
).join('\n');

const projectFiles: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({ name: 'read-only-fixture', version: '1.0.0' }),
  'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true } }),
  '.eslintrc.json': '{}',
  'app/orders.ts': `export function totalOrders(input: { items: Array<number> }): number {\n${duplicatedBlock}\n  return value0 + value29;\n}\n`,
  'lib/invoices.ts': `export function totalInvoices(input: { items: Array<number> }): number {\n${duplicatedBlock}\n  return value0 + value29;\n}\n`,
};

async function listTree(root: string, directory = root): Promise<Array<string>> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  const paths: Array<string> = [];
  for (const entry of entries) {
    const absolutePath = path.join(directory, entry.name);
    const stats = await fs.stat(absolutePath);
    paths.push(
      `${path.relative(root, absolutePath)} ${stats.size.toString()} ${stats.mtimeMs.toString()}`,
    );
    if (entry.isDirectory()) paths.push(...(await listTree(root, absolutePath)));
  }
  return paths.toSorted((a, b) => a.localeCompare(b));
}

async function setReadOnly(root: string, isReadOnly: boolean): Promise<void> {
  const entries = await fs.readdir(root, { withFileTypes: true, recursive: true });
  for (const entry of entries) {
    const mode = entry.isDirectory() ? 0o555 : 0o444;
    await fs.chmod(path.join(entry.parentPath, entry.name), isReadOnly ? mode : 0o755);
  }
  await fs.chmod(root, isReadOnly ? 0o555 : 0o755);
}

describe('aspects on a read-only project', () => {
  let projectRoot: string;
  let treeBefore: ReadonlyArray<string>;
  let result: AuditResult;

  beforeAll(async () => {
    projectRoot = await createTemporaryProject('tech-audit-read-only-');
    for (const [file, content] of Object.entries(projectFiles)) {
      await fs.mkdir(path.dirname(path.join(projectRoot, file)), { recursive: true });
      await fs.writeFile(path.join(projectRoot, file), content);
    }
    treeBefore = await listTree(projectRoot);
    await setReadOnly(projectRoot, true);

    // Every aspect that runs locally: not the Docker or AI ones, and not those that query an
    // advisory database or registry (they declare a cache TTL for that reason).
    const runner = new AuditRunner();
    for (const metadata of getAvailableAspects()) {
      const aspect = metadata.create();
      if (metadata.isDockerRequired === true) continue;
      if (artifactWritingAspectIds.has(metadata.id) || aspect.cacheTtlMs !== undefined) continue;
      runner.registerAspect(aspect, metadata.category);
    }
    const context = new FileSystemAuditContext(projectRoot, Object.keys(projectFiles));
    result = await runner.run(context);
  }, 120_000);

  afterAll(async () => {
    await setReadOnly(projectRoot, false);
    await fs.rm(projectRoot, { recursive: true, force: true });
  });

  it('writes nothing into the project', async () => {
    expect(await listTree(projectRoot)).toEqual(treeBefore);
  });

  it('detects duplication in sources that are not under src/', () => {
    const duplication = result.aspects.find((aspect) => aspect.aspectId === 'duplication');

    expect(duplication?.issues.map((issue) => issue.filePath)).toEqual([
      expect.stringMatching(/^(?:app\/orders|lib\/invoices)\.ts$/u),
    ]);
  });

  it('skips TypeScript and ESLint with a reason when the project has not installed them', () => {
    const skipped = new Map<AspectId, string>(
      (result.skippedAspects ?? []).map((aspect) => [aspect.aspectId, aspect.reason]),
    );

    expect(skipped.get('typescript' as AspectId)).toContain('TypeScript is not installed');
    expect(skipped.get('eslint' as AspectId)).toContain('ESLint is not installed');
  });
});
