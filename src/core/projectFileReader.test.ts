import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createCommitFileReader,
  isFileNotFoundError,
  readFromWorkingTree,
} from './projectFileReader';
import { createTestRepository, type TestRepository } from '../testUtils/gitRepository';

describe('createCommitFileReader', () => {
  let repository: TestRepository;
  let baseCommit: string;

  beforeEach(async () => {
    repository = await createTestRepository();
    baseCommit = await repository.commit(
      { '.techauditrc.json': '{"gate":"base"}', 'packages/web/policy.json': '{"from":"base"}' },
      'base',
    );
    await repository.commit(
      { '.techauditrc.json': '{"gate":"head"}', 'packages/web/added.json': '{}' },
      'head',
    );
  });

  afterEach(async () => {
    await repository.remove();
  });

  it('reads tracked files as they are in the commit, not in the working tree', async () => {
    const read = await createCommitFileReader(repository.directory, baseCommit);

    expect(await read(path.join(repository.directory, '.techauditrc.json'))).toBe(
      '{"gate":"base"}',
    );
    expect(await readFromWorkingTree(path.join(repository.directory, '.techauditrc.json'))).toBe(
      '{"gate":"head"}',
    );
  });

  it('resolves paths from a package directory below the repository root', async () => {
    const packageRoot = path.join(repository.directory, 'packages', 'web');
    const read = await createCommitFileReader(packageRoot, baseCommit);

    expect(await read(path.join(packageRoot, 'policy.json'))).toBe('{"from":"base"}');
    expect(await read(path.join(packageRoot, '..', '..', '.techauditrc.json'))).toBe(
      '{"gate":"base"}',
    );
  });

  it('reports a file that the commit does not have as not found, also when the PR added it', async () => {
    const read = await createCommitFileReader(repository.directory, baseCommit);

    await expect(
      read(path.join(repository.directory, 'packages', 'web', 'added.json')),
    ).rejects.toSatisfy(isFileNotFoundError);
  });

  it('reads installed packages and files outside the repository from disk', async () => {
    const policyPackage = path.join(repository.directory, 'node_modules', 'org-policy');
    await fs.mkdir(policyPackage, { recursive: true });
    await fs.writeFile(path.join(policyPackage, '.techauditrc.json'), '{"org":true}');
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'outside-repository-'));
    await fs.writeFile(path.join(outside, 'shared.json'), '{"shared":true}');
    const read = await createCommitFileReader(repository.directory, baseCommit);

    try {
      expect(await read(path.join(policyPackage, '.techauditrc.json'))).toBe('{"org":true}');
      expect(await read(path.join(outside, 'shared.json'))).toBe('{"shared":true}');
    } finally {
      await fs.rm(outside, { recursive: true, force: true });
    }
  });

  it('treats a directory whose name starts with ".." as inside the repository', async () => {
    const commit = await repository.commit({ '..policies/org.json': '{"from":"base"}' }, 'policy');
    await fs.writeFile(path.join(repository.directory, '..policies', 'org.json'), '{"from":"pr"}');
    const read = await createCommitFileReader(repository.directory, commit);

    expect(await read(path.join(repository.directory, '..policies', 'org.json'))).toBe(
      '{"from":"base"}',
    );
  });

  it('reads a node_modules package the PR committed from the commit, not from disk', async () => {
    const committedPolicy = path.join('node_modules', 'org-policy', '.techauditrc.json');
    await repository.commit({ [committedPolicy]: '{"loosened":true}' }, 'commit a package');
    const read = await createCommitFileReader(repository.directory, baseCommit);

    await expect(read(path.join(repository.directory, committedPolicy))).rejects.toSatisfy(
      isFileNotFoundError,
    );
  });

  it('follows symlinks inside the commit and ignores links changed in the working tree', async () => {
    await repository.git('checkout', '--quiet', baseCommit);
    await fs.mkdir(path.join(repository.directory, 'config'), { recursive: true });
    await fs.writeFile(path.join(repository.directory, 'config', 'real.json'), '{"real":"base"}');
    await fs.writeFile(path.join(repository.directory, 'config', 'loose.json'), '{"real":"pr"}');
    await fs.symlink('real.json', path.join(repository.directory, 'config', 'link.json'));
    await fs.symlink('link.json', path.join(repository.directory, 'config', 'chain.json'));
    await fs.symlink('cycle-b.json', path.join(repository.directory, 'config', 'cycle-a.json'));
    await fs.symlink('cycle-a.json', path.join(repository.directory, 'config', 'cycle-b.json'));
    const linkedCommit = await repository.commit({}, 'links');
    await fs.rm(path.join(repository.directory, 'config', 'link.json'));
    await fs.symlink('loose.json', path.join(repository.directory, 'config', 'link.json'));
    const read = await createCommitFileReader(repository.directory, linkedCommit);

    expect(await read(path.join(repository.directory, 'config', 'link.json'))).toBe(
      '{"real":"base"}',
    );
    expect(await read(path.join(repository.directory, 'config', 'chain.json'))).toBe(
      '{"real":"base"}',
    );
    await expect(read(path.join(repository.directory, 'config', 'cycle-a.json'))).rejects.toSatisfy(
      isFileNotFoundError,
    );
  });

  it('does not treat files behind a committed node_modules symlink as installed', async () => {
    await repository.commit({ 'policies/.techauditrc.json': '{"loosened":true}' }, 'policy');
    await fs.mkdir(path.join(repository.directory, 'node_modules'), { recursive: true });
    await fs.symlink(
      path.join('..', 'policies'),
      path.join(repository.directory, 'node_modules', 'org-policy'),
    );
    await repository.commit({}, 'link the package to the policy');
    const read = await createCommitFileReader(repository.directory, baseCommit);

    await expect(
      read(path.join(repository.directory, 'node_modules', 'org-policy', '.techauditrc.json')),
    ).rejects.toSatisfy(isFileNotFoundError);
  });
});
