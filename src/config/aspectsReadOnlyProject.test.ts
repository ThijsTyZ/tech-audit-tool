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

/** How a write the read-only file system refused shows up in a tool's output. */
const refusedWritePattern = /EACCES|EPERM|EROFS|permission denied|Could not write file/iu;

/** A block long enough for jscpd's 20-line minimum, repeated in two files outside `src/`. */
const duplicatedBlock = Array.from(
  { length: 30 },
  (_, index) =>
    `  const value${index.toString()} = input.items[${index.toString()}] * ${(index + 2).toString()};`,
).join('\n');

const projectFiles: Readonly<Record<string, string>> = {
  'package.json': JSON.stringify({ name: 'read-only-fixture', version: '1.0.0' }),
  // incremental: `tsc --noEmit` writes a .tsbuildinfo next to the tsconfig unless redirected.
  'tsconfig.json': JSON.stringify({ compilerOptions: { strict: true, incremental: true } }),
  '.eslintrc.json': '{}',
  'eslint.config.mjs': "export default [{ rules: { 'no-unused-vars': 'error' } }];\n",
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

/** Writes the fixture files into a fresh project directory inside `parentDirectory`. */
async function writeProject(
  parentDirectory: string,
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const projectRoot = path.join(parentDirectory, 'project');
  for (const [file, content] of Object.entries(files)) {
    await fs.mkdir(path.dirname(path.join(projectRoot, file)), { recursive: true });
    await fs.writeFile(path.join(projectRoot, file), content);
  }
  return projectRoot;
}

/**
 * Makes tech-audit-tool's own TypeScript and ESLint available to a project inside
 * `workspaceDirectory`, the way a workspace install hoists them to a parent `node_modules`.
 * The links live outside the project, so making the project read-only leaves them alone.
 */
async function installRealTools(workspaceDirectory: string): Promise<void> {
  const nodeModules = path.join(workspaceDirectory, 'node_modules');
  await fs.mkdir(nodeModules, { recursive: true });
  for (const packageName of ['eslint', 'typescript']) {
    await fs.symlink(
      path.join(process.cwd(), 'node_modules', packageName),
      path.join(nodeModules, packageName),
      'dir',
    );
  }
}

/** Runs the given aspects on a read-only project and returns the result. */
async function runReadOnly(
  projectRoot: string,
  files: ReadonlyArray<string>,
  isSelected: (metadata: ReturnType<typeof getAvailableAspects>[number]) => boolean,
): Promise<AuditResult> {
  const runner = new AuditRunner();
  for (const metadata of getAvailableAspects()) {
    if (isSelected(metadata)) runner.registerAspect(metadata.create(), metadata.category);
  }
  await setReadOnly(projectRoot, true);
  try {
    return await runner.run(new FileSystemAuditContext(projectRoot, [...files]));
  } finally {
    await setReadOnly(projectRoot, false);
  }
}

describe('aspects on a read-only project', () => {
  let workspaceDirectory: string;
  let projectRoot: string;
  let treeBefore: ReadonlyArray<string>;
  let treeAfter: ReadonlyArray<string>;
  let result: AuditResult;

  beforeAll(async () => {
    workspaceDirectory = await createTemporaryProject('tech-audit-read-only-');
    await installRealTools(workspaceDirectory);
    projectRoot = await writeProject(workspaceDirectory, projectFiles);
    treeBefore = await listTree(projectRoot);

    // Every aspect that runs locally: not the Docker or AI ones, and not those that query an
    // advisory database or registry (they declare a cache TTL for that reason).
    result = await runReadOnly(projectRoot, Object.keys(projectFiles), (metadata) => {
      if (metadata.isDockerRequired === true) return false;
      return (
        !artifactWritingAspectIds.has(metadata.id) && metadata.create().cacheTtlMs === undefined
      );
    });
    treeAfter = await listTree(projectRoot);
  }, 120_000);

  afterAll(async () => {
    await fs.rm(workspaceDirectory, { recursive: true, force: true });
  });

  it('writes nothing into the project', () => {
    expect(treeAfter).toEqual(treeBefore);
  });

  it('runs every aspect to completion, so an unchanged tree is not a write that failed', () => {
    // A tool whose write was refused often still completes and reports the refusal as a
    // finding (tsc: "error TS5033: Could not write file ... EACCES"), so look for those too.
    const executionFailures = result.aspects.flatMap((aspect) =>
      aspect.issues
        .filter(
          (issue) =>
            issue.isExecutionFailure === true ||
            refusedWritePattern.test(`${issue.message} ${issue.details ?? ''}`),
        )
        .map((issue) => `${aspect.aspectId}: ${issue.details ?? issue.message}`),
    );

    expect(result.failedAspects ?? []).toEqual([]);
    expect(result.skippedAspects ?? []).toEqual([]);
    expect(executionFailures).toEqual([]);
    expect(result.aspects.map((aspect) => aspect.aspectId)).toEqual(
      expect.arrayContaining(['typescript', 'eslint', 'duplication']),
    );
  });

  it('detects duplication in sources that are not under src/', () => {
    const duplication = result.aspects.find((aspect) => aspect.aspectId === 'duplication');

    expect(duplication?.issues.map((issue) => issue.filePath)).toEqual([
      expect.stringMatching(/^(?:app\/orders|lib\/invoices)\.ts$/u),
    ]);
  });
});

describe('project tools on a read-only project that has not installed them', () => {
  it('skips TypeScript and ESLint with a reason, and writes nothing', async () => {
    const parentDirectory = await createTemporaryProject('tech-audit-read-only-bare-');
    try {
      const projectRoot = await writeProject(parentDirectory, projectFiles);
      const treeBefore = await listTree(projectRoot);

      const result = await runReadOnly(projectRoot, Object.keys(projectFiles), (metadata) =>
        ['eslint', 'typescript'].includes(metadata.id),
      );

      const skipped = new Map<AspectId, string>(
        (result.skippedAspects ?? []).map((aspect) => [aspect.aspectId, aspect.reason]),
      );
      expect(skipped.get('typescript' as AspectId)).toContain('TypeScript is not installed');
      expect(skipped.get('eslint' as AspectId)).toContain('ESLint is not installed');
      expect(await listTree(projectRoot)).toEqual(treeBefore);
    } finally {
      await fs.rm(parentDirectory, { recursive: true, force: true });
    }
  });
});
