import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

import { BundleBudgetAspect, defaultBundleBaselineFileName } from './BundleBudgetAspect';
import { type AuditConfig, type AuditContext, type AuditIssue } from '../../types';

describe('BundleBudgetAspect', () => {
  const aspect = new BundleBudgetAspect();
  const temporaryDirectories: Array<string> = [];

  afterEach(async () => {
    await Promise.all(
      temporaryDirectories
        .splice(0)
        .map((directory) => fs.rm(directory, { recursive: true, force: true })),
    );
  });

  /** Creates a project whose files are sized in kilobytes rather than written verbatim. */
  const createProject = async (assetKilobytes: Record<string, number>): Promise<string> => {
    const projectRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'bundle-budget-'));
    temporaryDirectories.push(projectRoot);
    for (const [relativePath, kilobytes] of Object.entries(assetKilobytes)) {
      const absolutePath = path.join(projectRoot, relativePath);
      await fs.mkdir(path.dirname(absolutePath), { recursive: true });
      await fs.writeFile(absolutePath, 'x'.repeat(kilobytes * 1024));
    }
    return projectRoot;
  };

  const contextFor = (
    projectRoot: string,
    config: AuditConfig = {},
    overrides: Partial<AuditContext> = {},
  ): AuditContext =>
    ({
      projectRoot,
      files: [],
      config,
      isPullRequestMode: false,
      getChangedFiles: async (): Promise<ReadonlyArray<string>> => [],
      ...overrides,
    }) as unknown as AuditContext;

  const highIssues = (issues: ReadonlyArray<AuditIssue>): ReadonlyArray<AuditIssue> =>
    issues.filter((issue) => issue.severity === 'high');

  const readBaseline = async (
    projectRoot: string,
  ): Promise<{ totalBytes: number; groups: Record<string, number> }> => {
    const content = await fs.readFile(path.join(projectRoot, defaultBundleBaselineFileName));
    return JSON.parse(content.toString()) as {
      totalBytes: number;
      groups: Record<string, number>;
    };
  };

  const writeBaseline = async (
    projectRoot: string,
    totalBytes: number,
    groups: Record<string, number>,
  ): Promise<void> => {
    await fs.writeFile(
      path.join(projectRoot, defaultBundleBaselineFileName),
      JSON.stringify({
        version: 1,
        generatedAt: '2026-01-01T00:00:00.000Z',
        outputDirectory: 'dist',
        totalBytes,
        groups,
      }),
    );
  };

  const mainBudget: AuditConfig = {
    bundleBudget: { budgets: [{ name: 'main', pattern: '**/index-*.js', maxKb: 200 }] },
  };
  // Baseline entries are keyed by label and pattern, so two budgets sharing a name stay apart.
  const mainBaselineKey = 'main::**/index-*.js';

  it('passes when every chunk stays within its budget', async () => {
    const projectRoot = await createProject({
      'dist/assets/index-abc123.js': 100,
      'dist/assets/styles-abc123.css': 10,
    });

    const result = await aspect.run(contextFor(projectRoot, mainBudget));

    expect(highIssues(result.issues)).toEqual([]);
    expect(result.score).toBe(100);
    expect(result.summary).toContain('All bundle budgets pass');
  });

  it('fails the gate when a chunk exceeds its hard budget', async () => {
    const projectRoot = await createProject({
      'dist/assets/index-abc123.js': 400,
      'dist/assets/vendor-abc123.js': 10,
    });

    const result = await aspect.run(contextFor(projectRoot, mainBudget));

    const violations = highIssues(result.issues);
    expect(violations).toHaveLength(1);
    expect(violations[0]?.message).toContain("Bundle budget exceeded: 'main'");
    expect(violations[0]?.message).toContain('200KB budget');
    expect(result.score).toBeLessThan(100);
  });

  it('sums every asset matching one budget pattern', async () => {
    const projectRoot = await createProject({
      'dist/assets/a.css': 30,
      'dist/assets/nested/b.css': 30,
    });

    const result = await aspect.run(
      contextFor(projectRoot, {
        bundleBudget: { budgets: [{ name: 'styles', pattern: '**/*.css', maxKb: 50 }] },
      }),
    );

    expect(highIssues(result.issues)[0]?.message).toContain("'styles' is 60.0KB");
  });

  it('fails the gate on a size regression versus the baseline', async () => {
    const projectRoot = await createProject({ 'dist/assets/index-abc123.js': 150 });
    await writeBaseline(projectRoot, 100 * 1024, { [mainBaselineKey]: 100 * 1024 });

    const result = await aspect.run(contextFor(projectRoot, mainBudget));

    const regressions = highIssues(result.issues).filter((issue) =>
      issue.message.startsWith('Bundle regression'),
    );
    expect(regressions).toHaveLength(2);
    expect(regressions[0]?.message).toContain("'main' grew from 100.0KB to 150.0KB");
    expect(result.score).toBeLessThan(100);
  });

  it('accepts growth within the allowed regression percentage', async () => {
    const projectRoot = await createProject({ 'dist/assets/index-abc123.js': 102 });
    await writeBaseline(projectRoot, 100 * 1024, { [mainBaselineKey]: 100 * 1024 });

    const result = await aspect.run(contextFor(projectRoot, mainBudget));

    expect(highIssues(result.issues)).toEqual([]);
    expect(result.score).toBe(100);
  });

  it('honours a per-budget regression override', async () => {
    const projectRoot = await createProject({ 'dist/assets/index-abc123.js': 150 });
    await writeBaseline(projectRoot, 200 * 1024, { [mainBaselineKey]: 100 * 1024 });

    const result = await aspect.run(
      contextFor(projectRoot, {
        bundleBudget: {
          budgets: [{ name: 'main', pattern: '**/index-*.js', maxRegressionPercent: 100 }],
        },
      }),
    );

    expect(highIssues(result.issues)).toEqual([]);
  });

  it('records a baseline on the first run and compares against it afterwards', async () => {
    const projectRoot = await createProject({ 'dist/assets/index-abc123.js': 100 });

    const first = await aspect.run(contextFor(projectRoot, mainBudget));
    expect(first.issues.some((issue) => issue.message.includes('Recorded a bundle baseline'))).toBe(
      true,
    );

    const baseline = await readBaseline(projectRoot);
    expect(baseline.totalBytes).toBe(100 * 1024);
    expect(baseline.groups[mainBaselineKey]).toBe(100 * 1024);
  });

  it('rewrites the baseline instead of comparing when an update is requested', async () => {
    const projectRoot = await createProject({ 'dist/assets/index-abc123.js': 300 });
    await writeBaseline(projectRoot, 100 * 1024, { [mainBaselineKey]: 100 * 1024 });

    const result = await aspect.run(
      contextFor(projectRoot, {
        bundleBudget: { ...mainBudget.bundleBudget, shouldUpdateBaseline: true },
      }),
    );

    expect(result.issues.some((issue) => issue.message.startsWith('Bundle regression'))).toBe(
      false,
    );
    const baseline = await readBaseline(projectRoot);
    expect(baseline.totalBytes).toBe(300 * 1024);
  });

  it('never records a baseline from a PR branch', async () => {
    const projectRoot = await createProject({ 'dist/assets/index-abc123.js': 100 });

    const result = await aspect.run(
      contextFor(projectRoot, mainBudget, { isPullRequestMode: true }),
    );

    expect(result.issues.some((issue) => issue.message.includes('No bundle baseline found'))).toBe(
      true,
    );
    await expect(
      fs.access(path.join(projectRoot, defaultBundleBaselineFileName)),
    ).rejects.toThrow();
  });

  it('ignores an update request in PR mode and still compares against the baseline', async () => {
    const projectRoot = await createProject({ 'dist/assets/index-abc123.js': 300 });
    await writeBaseline(projectRoot, 100 * 1024, { [mainBaselineKey]: 100 * 1024 });

    const result = await aspect.run(
      contextFor(
        projectRoot,
        { bundleBudget: { ...mainBudget.bundleBudget, shouldUpdateBaseline: true } },
        { isPullRequestMode: true },
      ),
    );

    expect(
      highIssues(result.issues).some((issue) => issue.message.startsWith('Bundle regression')),
    ).toBe(true);
    const baseline = await readBaseline(projectRoot);
    expect(baseline.totalBytes).toBe(100 * 1024);
  });

  it('keeps two budgets that share a name apart in the baseline', async () => {
    const projectRoot = await createProject({
      'dist/a.js': 10,
      'dist/b.css': 20,
    });

    await aspect.run(
      contextFor(projectRoot, {
        bundleBudget: {
          budgets: [
            { name: 'shared', pattern: '**/*.js' },
            { name: 'shared', pattern: '**/*.css' },
          ],
        },
      }),
    );

    const baseline = await readBaseline(projectRoot);
    expect(baseline.groups).toEqual({
      'shared::**/*.js': 10 * 1024,
      'shared::**/*.css': 20 * 1024,
    });
  });

  it('treats a malformed baseline as absent instead of crashing', async () => {
    const projectRoot = await createProject({ 'dist/assets/index-abc123.js': 100 });
    await fs.writeFile(
      path.join(projectRoot, defaultBundleBaselineFileName),
      JSON.stringify({ version: 1, totalBytes: 1024, groups: null }),
    );

    const result = await aspect.run(contextFor(projectRoot, mainBudget));

    expect(result.score).toBe(100);
    expect(
      result.issues.some((issue) => issue.message.includes('Recorded a bundle baseline')),
    ).toBe(true);
  });

  it('flags a budget pattern that matches no assets', async () => {
    const projectRoot = await createProject({ 'dist/assets/index-abc123.js': 10 });

    const result = await aspect.run(
      contextFor(projectRoot, {
        bundleBudget: { budgets: [{ name: 'legacy', pattern: '**/legacy-*.js', maxKb: 10 }] },
      }),
    );

    const unmatched = result.issues.filter((issue) => issue.severity === 'low');
    expect(unmatched).toHaveLength(1);
    expect(unmatched[0]?.message).toContain("'legacy' matches no assets");
  });

  it('enforces a total budget across all assets', async () => {
    const projectRoot = await createProject({
      'dist/a.js': 60,
      'dist/b.css': 60,
    });

    const result = await aspect.run(contextFor(projectRoot, { bundleBudget: { totalMaxKb: 100 } }));

    expect(highIssues(result.issues)[0]?.message).toContain('Total bundle budget exceeded');
  });

  it('skips gracefully when there is no build output', async () => {
    const projectRoot = await createProject({ 'src/index.ts': 1 });

    const result = await aspect.run(contextFor(projectRoot, mainBudget));

    expect(result.score).toBe(100);
    expect(result.issues[0]?.severity).toBe('info');
    expect(result.summary).toContain('No build output found');
  });

  it('uses the configured output directory', async () => {
    const projectRoot = await createProject({ 'public/app.js': 300 });

    const result = await aspect.run(
      contextFor(projectRoot, {
        bundleBudget: {
          outputDirectories: ['public'],
          budgets: [{ name: 'app', pattern: 'app.js', maxKb: 100 }],
        },
      }),
    );

    expect(highIssues(result.issues)[0]?.message).toContain("Bundle budget exceeded: 'app'");
  });
});
