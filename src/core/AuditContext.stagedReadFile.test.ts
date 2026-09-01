import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { FileSystemAuditContext } from './AuditContext';

const execFileAsync = promisify(execFile);

describe('FileSystemAuditContext.readFile with staged changes (real git repository)', () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(path.join(tmpdir(), 'audit-context-staged-'));
    await execFileAsync('git', ['init'], { cwd: projectRoot });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: projectRoot,
    });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: projectRoot });
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('reads the staged snapshot of a partially staged file, not the newer working-tree edit', async () => {
    const filePath = path.join(projectRoot, 'index.ts');

    await writeFile(filePath, 'staged version\n');
    await execFileAsync('git', ['add', 'index.ts'], { cwd: projectRoot });
    // Edit the working tree further without re-staging, simulating a
    // partially staged file: what's on disk now differs from what will
    // actually be committed.
    await writeFile(filePath, 'unstaged version\n');

    const context = new FileSystemAuditContext(
      projectRoot,
      ['index.ts'],
      undefined,
      undefined,
      undefined,
      {},
      undefined,
      'HEAD',
      true,
    );

    const content = await context.readFile('index.ts');

    expect(content).toBe('staged version\n');
  });

  it('reads the working tree as normal when staged mode is off', async () => {
    const filePath = path.join(projectRoot, 'index.ts');

    await writeFile(filePath, 'staged version\n');
    await execFileAsync('git', ['add', 'index.ts'], { cwd: projectRoot });
    await writeFile(filePath, 'unstaged version\n');

    const context = new FileSystemAuditContext(projectRoot, ['index.ts']);

    const content = await context.readFile('index.ts');

    expect(content).toBe('unstaged version\n');
  });
});
