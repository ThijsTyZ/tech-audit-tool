import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadEvalFixtures, parseFixtureManifest } from './evalCorpus';

describe('parseFixtureManifest', () => {
  it('parses a valid manifest and normalizes file paths', () => {
    const fixture = parseFixtureManifest('demo', '/fixtures/demo/project', {
      description: 'Demo fixture',
      aspects: ['secrets', 'pipeline'],
      issues: [
        {
          aspect: 'secrets',
          file: String.raw`src\config.ts`,
          line: 3,
          severity: 'critical',
          note: 'key',
        },
        { aspect: 'pipeline', messageIncludes: 'No test step' },
      ],
    });

    expect(fixture).toEqual({
      name: 'demo',
      description: 'Demo fixture',
      projectDirectory: '/fixtures/demo/project',
      aspects: ['secrets', 'pipeline'],
      issues: [
        { aspect: 'secrets', file: 'src/config.ts', line: 3, severity: 'critical', note: 'key' },
        { aspect: 'pipeline', messageIncludes: 'No test step' },
      ],
    });
  });

  it('accepts a diff classification in a PR-mode scenario', () => {
    const fixture = parseFixtureManifest(
      'pr',
      '/p/project',
      { aspects: ['secrets'], issues: [{ aspect: 'secrets', file: 'a.ts', diff: 'pre-existing' }] },
      '/p/base',
    );

    expect(fixture.baseDirectory).toBe('/p/base');
    expect(fixture.issues).toEqual([{ aspect: 'secrets', file: 'a.ts', diff: 'pre-existing' }]);
  });

  it('accepts a commit message only in a PR-mode scenario', () => {
    const manifest = { aspects: ['secrets'], commitMessage: 'wip' };

    expect(parseFixtureManifest('pr', '/p/project', manifest, '/p/base').commitMessage).toBe('wip');
    expect(() => parseFixtureManifest('static', '/p/project', manifest)).toThrow(
      /"commitMessage" requires a base\/ directory/,
    );
  });

  it('rejects an unknown diff classification', () => {
    expect(() =>
      parseFixtureManifest(
        'pr',
        '/p/project',
        { aspects: ['secrets'], issues: [{ aspect: 'secrets', file: 'a.ts', diff: 'changed' }] },
        '/p/base',
      ),
    ).toThrow(/"diff" must be "in-diff" or "pre-existing"/);
  });

  it('treats a missing issues list as a clean fixture', () => {
    expect(parseFixtureManifest('clean', '/p', { aspects: ['secrets'] }).issues).toEqual([]);
  });

  it.each([
    ['a non-object manifest', []],
    ['missing aspects', { issues: [] }],
    ['an empty aspects list', { aspects: [] }],
    ['a non-array issues value', { aspects: ['secrets'], issues: {} }],
    ['an issue without aspect', { aspects: ['secrets'], issues: [{ file: 'a.ts' }] }],
    [
      'an issue for an unlisted aspect',
      { aspects: ['secrets'], issues: [{ aspect: 'pipeline', file: 'a.ts' }] },
    ],
    [
      'an unknown severity',
      { aspects: ['secrets'], issues: [{ aspect: 'secrets', file: 'a.ts', severity: 'fatal' }] },
    ],
    [
      'a non-integer line',
      { aspects: ['secrets'], issues: [{ aspect: 'secrets', file: 'a.ts', line: 1.5 }] },
    ],
    ['a line without file', { aspects: ['secrets'], issues: [{ aspect: 'secrets', line: 2 }] }],
    ['an unmatchable issue', { aspects: ['secrets'], issues: [{ aspect: 'secrets' }] }],
    ['an empty file string', { aspects: ['secrets'], issues: [{ aspect: 'secrets', file: ' ' }] }],
    [
      'a diff classification outside a PR-mode scenario',
      { aspects: ['secrets'], issues: [{ aspect: 'secrets', file: 'a.ts', diff: 'in-diff' }] },
    ],
  ])('rejects %s', (_label, manifest) => {
    expect(() => parseFixtureManifest('broken', '/p', manifest)).toThrow(/fixture "broken"/);
  });
});

describe('loadEvalFixtures', () => {
  let corpusDirectory: string;

  beforeEach(async () => {
    corpusDirectory = await mkdtemp(path.join(os.tmpdir(), 'eval-corpus-test-'));
  });

  afterEach(async () => {
    await rm(corpusDirectory, { recursive: true, force: true });
  });

  async function addFixture(name: string, manifest: unknown): Promise<void> {
    await mkdir(path.join(corpusDirectory, name, 'project'), { recursive: true });
    await writeFile(path.join(corpusDirectory, name, 'expected.json'), JSON.stringify(manifest));
  }

  it('loads every fixture directory sorted by name and ignores loose files', async () => {
    await addFixture('b-fixture', { aspects: ['secrets'] });
    await addFixture('a-fixture', { aspects: ['pipeline'] });
    await writeFile(path.join(corpusDirectory, 'README.md'), '# corpus');

    const fixtures = await loadEvalFixtures(corpusDirectory);

    expect(fixtures.map((fixture) => fixture.name)).toEqual(['a-fixture', 'b-fixture']);
    expect(fixtures[0]?.projectDirectory).toBe(path.join(corpusDirectory, 'a-fixture', 'project'));
  });

  it('marks a fixture with a base directory as a PR-mode scenario', async () => {
    await addFixture('pr-fixture', { aspects: ['secrets'] });
    await mkdir(path.join(corpusDirectory, 'pr-fixture', 'base'));

    const fixtures = await loadEvalFixtures(corpusDirectory);

    expect(fixtures[0]?.baseDirectory).toBe(path.join(corpusDirectory, 'pr-fixture', 'base'));
  });

  it('fails when a fixture has no project directory', async () => {
    await mkdir(path.join(corpusDirectory, 'empty'));

    await expect(loadEvalFixtures(corpusDirectory)).rejects.toThrow(/missing project\//);
  });
});
