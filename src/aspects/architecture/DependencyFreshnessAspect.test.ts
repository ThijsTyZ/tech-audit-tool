import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  clearPackumentCache,
  DependencyFreshnessAspect,
  scoreForLibyears,
} from './DependencyFreshnessAspect';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AspectResult, type DependencyFreshnessConfig } from '../../types';

/** Release dates per package and version; `latest` is the newest version listed. */
const registry: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  react: {
    '17.0.2': '2021-03-22T00:00:00.000Z',
    '18.2.0': '2022-06-14T00:00:00.000Z',
    '19.1.0': '2025-03-28T00:00:00.000Z',
  },
  lodash: { '4.17.20': '2020-08-13T00:00:00.000Z', '4.17.21': '2021-02-20T00:00:00.000Z' },
  vitest: { '1.0.0': '2023-12-04T00:00:00.000Z', '4.0.0': '2025-10-22T00:00:00.000Z' },
  zod: { '3.25.0': '2025-05-20T00:00:00.000Z', '3.25.1': '2025-05-21T00:00:00.000Z' },
  vite: { '6.0.0-beta.1': '2024-06-01T00:00:00.000Z', '6.0.0': '2024-11-26T00:00:00.000Z' },
};

const fetchMock = vi.fn((url: string) => {
  const name = decodeURIComponent(url.replace('https://registry.npmjs.org/', ''));
  const time = registry[name];
  if (time === undefined) return Promise.resolve({ ok: false, json: () => Promise.resolve({}) });
  const latest = Object.keys(time).at(-1) ?? '';
  return Promise.resolve({
    ok: true,
    json: () => Promise.resolve({ 'dist-tags': { latest }, time }),
  });
});

async function run(
  fileContents: Readonly<Record<string, string>>,
  dependencyFreshness?: DependencyFreshnessConfig,
): Promise<AspectResult> {
  const context = createFakeAuditContext({
    fileContents,
    ...(dependencyFreshness === undefined
      ? {}
      : { overrides: { config: { dependencyFreshness } } }),
  });
  return new DependencyFreshnessAspect().run(context);
}

function manifest(
  dependencies: Readonly<Record<string, string>>,
  devDependencies: Readonly<Record<string, string>> = {},
): string {
  return `${JSON.stringify({ name: 'app', dependencies, devDependencies }, undefined, 2)}\n`;
}

function npmLockfile(versions: Readonly<Record<string, string>>): string {
  const packages = Object.fromEntries(
    Object.entries(versions).map(([name, version]) => [`node_modules/${name}`, { version }]),
  );
  return JSON.stringify({ lockfileVersion: 3, packages: { '': {}, ...packages } });
}

describe('DependencyFreshnessAspect', () => {
  beforeEach(() => {
    clearPackumentCache();
    fetchMock.mockClear();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('scores an up-to-date project 100 without issues', async () => {
    const result = await run({
      'package.json': manifest({ react: '^19.1.0', zod: '^3.25.1' }),
    });

    expect(result.score).toBe(100);
    expect(result.issues).toEqual([]);
    expect(result.summary).toContain('0.0 libyears behind across 2 direct dependencies');
  });

  it('measures installed versions from the lockfile and reports outdated dependencies', async () => {
    const result = await run({
      'package.json': manifest({ react: '^18.2.0', lodash: '^4.17.20' }, { vitest: '^1.0.0' }),
      'package-lock.json': npmLockfile({ react: '18.2.0', lodash: '4.17.21', vitest: '1.0.0' }),
    });

    expect(result.issues.map((issue) => [issue.severity, issue.message, issue.line])).toEqual([
      ['low', "'react' is 1 major version behind, 2.8 libyears (18.2.0 → 19.1.0)", 4],
      ['medium', "'vitest' is 3 major versions behind, 1.9 libyears (1.0.0 → 4.0.0)", 8],
    ]);
    expect(result.details).toContain('4.7 libyears and 4 major versions behind');
    expect(result.score).toBe(100);
  });

  it('falls back to the range lower bound without a lockfile', async () => {
    const result = await run({ 'package.json': manifest({ lodash: '~4.17.20' }) });

    expect(result.issues).toEqual([]);
    expect(result.details).toContain('No readable lockfile');
    expect(result.summary).toContain('0.5 libyears behind');
  });

  it('uses the lowest includable bound of a range and keeps prerelease versions', async () => {
    const result = await run({
      'package.json': manifest({
        react: '>=17.0.2 <18 || ^18.2.0',
        lodash: '<5.0.0',
        zod: '>3.25.0',
        vite: '^6.0.0-beta.1',
      }),
    });

    expect(result.issues.map((issue) => issue.message)).toEqual([
      "'react' is 2 major versions behind, 4.0 libyears (17.0.2 → 19.1.0)",
    ]);
    expect(result.summary).toContain('across 2 direct dependencies');
    expect(fetchMock).not.toHaveBeenCalledWith(
      'https://registry.npmjs.org/lodash',
      expect.anything(),
    );
  });

  it('measures wildcard ranges from the lockfile only', async () => {
    const withLockfile = await run({
      'package.json': manifest({ react: '*', lodash: 'x' }),
      'package-lock.json': npmLockfile({ react: '18.2.0' }),
    });
    expect(withLockfile.issues.map((issue) => issue.message)).toEqual([
      "'react' is 1 major version behind, 2.8 libyears (18.2.0 → 19.1.0)",
    ]);
  });

  it('reads the direct dependency from the lockfile, not a nested transitive copy', async () => {
    const result = await run({
      'package.json': manifest({ lodash: '4.17.20' }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { dependencies: { lodash: '4.17.20' } },
          'node_modules/lodash': { version: '4.17.20' },
          'node_modules/other': { version: '1.0.0' },
          'node_modules/other/node_modules/lodash': { version: '4.17.21' },
        },
      }),
    });

    expect(result.summary).toContain('0.5 libyears behind');
  });

  it('excludes dependencies linked to a local workspace, even with a semver range', async () => {
    const result = await run({
      'package.json': manifest({ shared: '^1.0.0' }),
      'package-lock.json': JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { dependencies: { shared: '^1.0.0' } },
          'node_modules/shared': { link: true, resolved: 'packages/shared' },
          'packages/shared': { version: '1.0.0' },
        },
      }),
    });

    expect(result.summary).toBe('No registry dependencies to measure.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('reads pnpm v5 versions without their peer suffix', async () => {
    const result = await run({
      'package.json': manifest({ react: '^18.2.0' }),
      'pnpm-lock.yaml': [
        'lockfileVersion: 5.4',
        'specifiers:',
        '  react: ^18.2.0',
        'dependencies:',
        '  react: 18.2.0_zod@3.25.1',
        'packages:',
        '  /react/18.2.0_zod@3.25.1:',
        '    resolution: {integrity: sha512-test}',
        '',
      ].join('\n'),
    });

    expect(result.issues.map((issue) => issue.message)).toEqual([
      "'react' is 1 major version behind, 2.8 libyears (18.2.0 → 19.1.0)",
    ]);
  });

  it('retries a failed registry lookup once the failure has expired', async () => {
    const nowSpy = vi.spyOn(Date, 'now').mockReturnValue(1_000_000);
    const offline = vi.fn().mockRejectedValue(new Error('offline'));
    vi.stubGlobal('fetch', offline);
    const files = { 'package.json': manifest({ react: '^19.1.0' }) };

    const first = await run(files);
    const second = await run(files);
    expect(first.summary).toContain('not measured');
    expect(second.summary).toContain('not measured');
    expect(offline).toHaveBeenCalledTimes(1);

    vi.stubGlobal('fetch', fetchMock);
    nowSpy.mockReturnValue(1_000_000 + 5 * 60 * 1000 + 1);
    const recovered = await run(files);
    expect(recovered.summary).toContain('0.0 libyears behind');
    nowSpy.mockRestore();
  });

  it('marks a result past the lookup cap as partial and extrapolates its score', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: () =>
            Promise.resolve({
              'dist-tags': { latest: '1.0.1' },
              time: { '1.0.0': '2020-01-01T00:00:00.000Z', '1.0.1': '2020-12-31T06:00:00.000Z' },
            }),
        }),
      ),
    );
    const dependencies = Object.fromEntries(
      Array.from({ length: 151 }, (_, index) => [
        `dep-${String(index).padStart(3, '0')}`,
        '^1.0.0',
      ]),
    );

    const result = await run(
      { 'package.json': manifest(dependencies) },
      { targetLibyears: 100, maxLibyears: 200 },
    );

    expect(result.summary).toContain('Partial: 1 more direct dependencies were not looked up.');
    expect(result.score).toBe(scoreForLibyears(151, 100, 200));
    expect(result.issues.at(-1)).toMatchObject({
      severity: 'info',
      message: 'Partial measurement: 1 of 151 direct dependencies were not looked up',
    });
  });

  it('applies the configured thresholds and can leave devDependencies out', async () => {
    const files = {
      'package.json': manifest({ react: '^17.0.2' }, { vitest: '^1.0.0' }),
    };

    const strict = await run(files, { targetLibyears: 1, maxLibyears: 6 });
    expect(strict.score).toBe(scoreForLibyears(4 + 1.9, 1, 6));
    expect(strict.score).toBeLessThan(10);

    const productionOnly = await run(files, {
      targetLibyears: 1,
      maxLibyears: 6,
      scope: 'production',
    });
    expect(productionOnly.issues.map((issue) => issue.message)).toEqual([
      "'react' is 2 major versions behind, 4.0 libyears (17.0.2 → 19.1.0)",
    ]);
    expect(productionOnly.score).toBe(scoreForLibyears(4, 1, 6));
  });

  it('skips non-registry specifiers and caches registry lookups per package', async () => {
    const files = {
      'package.json': manifest({
        react: '^19.1.0',
        local: 'file:../local',
        shared: 'workspace:*',
        aliased: 'npm:react@^18',
        tagged: 'latest',
      }),
    };

    await run(files);
    await run(files);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('https://registry.npmjs.org/react', expect.anything());
  });

  it('degrades to an unmeasured result when the registry is unreachable', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('offline')));

    const result = await run({ 'package.json': manifest({ react: '^18.2.0' }) });

    expect(result.score).toBe(100);
    expect(result.issues).toEqual([]);
    expect(result.summary).toContain('not measured');
  });

  it('reports a missing package.json', async () => {
    const result = await run({});

    expect(result.score).toBe(0);
  });
});

describe('scoreForLibyears', () => {
  it('is 100 up to the target, 0 from the maximum, and linear in between', () => {
    expect(scoreForLibyears(5, 10, 50)).toBe(100);
    expect(scoreForLibyears(10, 10, 50)).toBe(100);
    expect(scoreForLibyears(30, 10, 50)).toBe(50);
    expect(scoreForLibyears(50, 10, 50)).toBe(0);
    expect(scoreForLibyears(80, 10, 50)).toBe(0);
  });
});
