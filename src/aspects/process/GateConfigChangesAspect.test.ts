import { describe, expect, it } from 'vitest';

import { GateConfigChangesAspect } from './GateConfigChangesAspect';
import { createFakeAuditContext } from '../../testUtils/fakeAuditContext';
import { type AuditConfig, type AuditContext } from '../../types';

describe('GateConfigChangesAspect', () => {
  const aspect = new GateConfigChangesAspect();

  const pullRequestContext = (
    changedFiles: ReadonlyArray<string>,
    config: AuditConfig = {},
  ): AuditContext => {
    return createFakeAuditContext({
      overrides: {
        config,
        isPullRequestMode: true,
        getChangedFiles: () => Promise.resolve(changedFiles),
      },
    });
  };

  it('flags a PR that loosens .techauditrc.json', async () => {
    const result = await aspect.run(pullRequestContext(['src/app.ts', '.techauditrc.json']));

    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]).toMatchObject({
      severity: 'high',
      message: "Gate configuration changed: '.techauditrc.json'",
      filePath: '.techauditrc.json',
    });
    expect(result.issues[0]?.details).toContain("gated with the base branch's version");
    expect(result.score).toBe(90);
  });

  it('flags the baseline, the false-positive file and local plugins, also in a monorepo package', async () => {
    const result = await aspect.run(
      pullRequestContext(
        [
          'packages/web/.techauditrc.json',
          'packages/web/audit/baseline.json',
          '.techauditrc.falsepositives.json',
          'tools/audit-plugin.js',
        ],
        {
          baseline: { path: 'audit/baseline.json' },
          plugins: ['./tools/audit-plugin.js', 'npm-plugin'],
        },
      ),
    );

    expect(result.issues.map((issue) => [issue.filePath, issue.severity])).toEqual([
      ['packages/web/.techauditrc.json', 'high'],
      ['packages/web/audit/baseline.json', 'medium'],
      ['.techauditrc.falsepositives.json', 'medium'],
      ['tools/audit-plugin.js', 'high'],
    ]);
    expect(result.score).toBe(60);
  });

  it('resolves extensionless and directory plugin specifiers like require() does', async () => {
    const result = await aspect.run(
      pullRequestContext(
        [
          'tools/audit-plugin.js',
          'tools/audit-plugin/index.js',
          'tools/audit-plugin/package.json',
          'tools/audit-plugin/rules/naming.js',
          'packages/web/plugins/local/index.mjs',
          'tools/audit-plugin-other.js',
          'tools/audit-plugins/index.js',
        ],
        { plugins: ['./tools/audit-plugin', './plugins/local/'] },
      ),
    );

    expect(result.issues.map((issue) => issue.filePath)).toEqual([
      'tools/audit-plugin.js',
      'tools/audit-plugin/index.js',
      'tools/audit-plugin/package.json',
      'tools/audit-plugin/rules/naming.js',
      'packages/web/plugins/local/index.mjs',
    ]);
  });

  it('passes a PR that does not touch the gate configuration', async () => {
    const result = await aspect.run(
      pullRequestContext(['src/app.ts', 'docs/techauditrc.md', 'config/.techauditrc.json.bak']),
    );

    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
  });

  it('does nothing outside a PR review', async () => {
    const result = await aspect.run(createFakeAuditContext({ files: ['.techauditrc.json'] }));

    expect(result.issues).toEqual([]);
    expect(result.score).toBe(100);
  });
});
