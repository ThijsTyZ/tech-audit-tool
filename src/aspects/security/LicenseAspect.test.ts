import * as checker from 'license-checker-rseidelsohn';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest';

import { LicenseAspect } from './LicenseAspect';
import { type AuditConfig, type AuditContext } from '../../types';

vi.mock('license-checker-rseidelsohn', () => ({
  init: vi.fn(),
}));

type LicenseMap = Record<string, { readonly licenses?: string | ReadonlyArray<string> }>;

describe('LicenseAspect', () => {
  const aspect = new LicenseAspect();
  const temporaryDirectories: Array<string> = [];

  const createContext = async (
    options: {
      readonly hasNodeModules?: boolean;
      readonly config?: AuditConfig;
      readonly overrides?: Partial<AuditContext>;
    } = {},
  ): Promise<AuditContext> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'license-aspect-'));
    temporaryDirectories.push(projectRoot);
    if (options.hasNodeModules ?? true) {
      await fs.mkdir(path.join(projectRoot, 'node_modules'));
    }
    return {
      projectRoot,
      files: [],
      config: options.config ?? {},
      isPullRequestMode: false,
      getChangedFiles: async () => [],
      ...options.overrides,
    } as unknown as AuditContext;
  };

  const mockLicenses = (packages: LicenseMap): void => {
    (checker.init as Mock).mockImplementation(
      (_options: unknown, callback: (error: Error | null, packages: LicenseMap) => void) => {
        callback(null, packages);
      },
    );
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  it('flags copyleft, unapproved and missing licenses', async () => {
    const context = await createContext();
    mockLicenses({
      'copyleft@1.0.0': { licenses: 'GPL-3.0' },
      'custom@1.0.0': { licenses: 'WTFPL' },
      'unknown@1.0.0': {},
      'react@19.0.0': { licenses: 'MIT' },
    });

    const result = await aspect.run(context);

    const severities = result.issues.map((issue) => issue.severity);
    expect(severities).toEqual(['high', 'low', 'medium']);
    expect(result.issues[0]?.message).toContain('copyleft@1.0.0 uses high-risk license: GPL-3.0');
    // 100 - 10 (high risk) - 1 (unapproved) - 2 (missing)
    expect(result.score).toBe(87);
    expect(result.details).toContain('**GPL-3.0**: copyleft@1.0.0');
  });

  it('accepts permissive licenses, including composite and parenthesised expressions', async () => {
    const context = await createContext();
    mockLicenses({
      'a@1.0.0': { licenses: 'MIT' },
      'b@1.0.0': { licenses: '(MIT OR Apache-2.0)' },
      'c@1.0.0': { licenses: ['ISC', 'MIT'] },
      'd@1.0.0': { licenses: 'Apache 2.0' },
      'e@1.0.0': { licenses: 'BSD*' },
    });

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
    expect(result.summary).toBe('All 5 dependencies use approved licenses.');
  });

  it('honours licenses allowed in the project configuration', async () => {
    const context = await createContext({ config: { licenses: { allowed: ['WTFPL'] } } });
    mockLicenses({ 'custom@1.0.0': { licenses: 'WTFPL' } });

    const result = await aspect.run(context);

    expect(result.issues).toHaveLength(0);
  });

  it('skips with a zero score when node_modules is missing', async () => {
    const context = await createContext({ hasNodeModules: false });

    const result = await aspect.run(context);

    expect(result.score).toBe(0);
    expect(result.summary).toContain('node_modules not found');
    expect(checker.init).not.toHaveBeenCalled();
  });

  it('skips in pull request mode when no dependency manifests changed', async () => {
    const context = await createContext({
      overrides: { isPullRequestMode: true, getChangedFiles: async () => ['src/index.ts'] },
    });

    const result = await aspect.run(context);

    expect(result.score).toBe(100);
    expect(result.summary).toBe('No dependency changes in this PR.');
    expect(checker.init).not.toHaveBeenCalled();
  });
});
