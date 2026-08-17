import { describe, it, expect } from 'vitest';

import { FeatureFlagHygieneAspect } from './FeatureFlagHygieneAspect';
import { type AuditContext } from '../../types';

describe('FeatureFlagHygieneAspect', () => {
  const aspect = new FeatureFlagHygieneAspect();

  const mockContext = (
    files: Array<string>,
    fileContentMap: Record<string, string>,
  ): AuditContext =>
    ({
      projectRoot: '/test',
      files,
      isPullRequestMode: false,
      readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
      fileExists: async (filePath: string) => Boolean(fileContentMap[filePath]),
      getChangedFiles: async () => [],
      getDiff: async () => '',
    }) as unknown as AuditContext;

  it('returns score 100 and skips when no flag config or SDK is present', async () => {
    const context = mockContext(['src/index.ts'], {
      'src/index.ts': 'export const value = 1;',
    });

    const result = await aspect.run(context);
    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.summary).toContain('skipping');
  });

  it('flags a flag hardcoded to a boolean literal as always-on/off', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': JSON.stringify({ newCheckout: true }),
      'src/checkout.ts': "if (isFeatureEnabled('newCheckout')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    const alwaysOnIssue = result.issues.find((issue) => issue.message.includes('always-on'));
    expect(alwaysOnIssue).toBeDefined();
    expect(alwaysOnIssue?.filePath).toBe('flags.json');
    expect(alwaysOnIssue?.severity).toBe('medium');
  });

  it('flags an object-shaped flag with a boolean enabled field and no rollout targeting', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': JSON.stringify({
        newCheckout: { enabled: false, owner: 'team-checkout' },
      }),
      'src/checkout.ts': "if (isFeatureEnabled('newCheckout')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    const alwaysOffIssue = result.issues.find((issue) => issue.message.includes('always-off'));
    expect(alwaysOffIssue).toBeDefined();
  });

  it('does not flag always-on/off when a rollout indicator is present', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': JSON.stringify({
        newCheckout: { enabled: true, percentage: 50, expires: '2026-12-01' },
      }),
      'src/checkout.ts': "if (isFeatureEnabled('newCheckout')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    expect(result.issues.find((issue) => issue.message.includes('always-'))).toBeUndefined();
  });

  it('flags a flag entry with no cleanup/expiry metadata', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': JSON.stringify({
        newCheckout: { enabled: true, percentage: 50 },
      }),
      'src/checkout.ts': "if (isFeatureEnabled('newCheckout')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    const noCleanupIssue = result.issues.find((issue) =>
      issue.message.includes('no cleanup/expiry metadata'),
    );
    expect(noCleanupIssue).toBeDefined();
    expect(noCleanupIssue?.severity).toBe('low');
  });

  it('does not flag a flag entry that has cleanup metadata', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': JSON.stringify({
        newCheckout: { enabled: true, percentage: 50, expires: '2026-12-01' },
      }),
      'src/checkout.ts': "if (isFeatureEnabled('newCheckout')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    expect(
      result.issues.find((issue) => issue.message.includes('no cleanup/expiry metadata')),
    ).toBeUndefined();
  });

  it('recognizes a .flagsrc.json config file', async () => {
    const context = mockContext(['.flagsrc.json', 'src/checkout.ts'], {
      '.flagsrc.json': JSON.stringify({ newCheckout: true }),
      'src/checkout.ts': "if (isFeatureEnabled('newCheckout')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    const alwaysOnIssue = result.issues.find((issue) => issue.message.includes('always-on'));
    expect(alwaysOnIssue).toBeDefined();
    expect(alwaysOnIssue?.filePath).toBe('.flagsrc.json');
  });

  it('does not treat an unrelated isEnabled() call on a receiver as flag usage', async () => {
    const context = mockContext(['flags.json', 'src/permissions.ts'], {
      'flags.json': JSON.stringify({
        newCheckout: { enabled: true, percentage: 50, expires: '2026-12-01' },
      }),
      'src/permissions.ts': "if (permissions.isEnabled('admin')) { grantAccess(); }",
    });

    const result = await aspect.run(context);
    expect(result.issues.find((issue) => issue.message.includes('"admin"'))).toBeUndefined();
  });

  it('still detects a standalone isEnabled() call as flag usage', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': JSON.stringify({
        newCheckout: { enabled: true, percentage: 50, expires: '2026-12-01' },
      }),
      'src/checkout.ts': "if (isEnabled('unknownFlag')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    expect(result.issues.find((issue) => issue.message.includes('"unknownFlag"'))).toBeDefined();
  });

  it('does not report missing-from-config issues when the config file is invalid JSON', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': '{ not valid json',
      'src/checkout.ts': "if (isFeatureEnabled('someFlag')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    expect(
      result.issues.find((issue) => issue.message.includes('not defined in the flag config')),
    ).toBeUndefined();
  });

  it('flags a flag referenced in code but missing from the flag config', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': JSON.stringify({
        newCheckout: { enabled: true, percentage: 50, expires: '2026-12-01' },
      }),
      'src/checkout.ts': "if (isFeatureEnabled('unknownFlag')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    const missingIssue = result.issues.find((issue) =>
      issue.message.includes('not defined in the flag config'),
    );
    expect(missingIssue).toBeDefined();
    expect(missingIssue?.filePath).toBe('src/checkout.ts');
  });

  it('flags a flag defined in config but never referenced in code as dead', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': JSON.stringify({
        deadFlag: { enabled: true, percentage: 50, expires: '2026-12-01' },
      }),
      'src/checkout.ts': 'export const value = 1;',
    });

    const result = await aspect.run(context);
    const deadIssue = result.issues.find((issue) => issue.message.includes('likely dead'));
    expect(deadIssue).toBeDefined();
    expect(deadIssue?.filePath).toBe('flags.json');
  });

  it('detects flag usage via the LaunchDarkly variation() pattern and flagsmith SDK dependency', async () => {
    const context = mockContext(['package.json', 'src/checkout.ts'], {
      'package.json': JSON.stringify({ dependencies: { flagsmith: '^4.0.0' } }),
      'src/checkout.ts': "const enabled = ldClient.variation('new-checkout', user, false);",
    });

    const result = await aspect.run(context);
    // No local config file, so no cross-reference issues are produced, but the
    // SDK dependency alone should be enough evidence to run (not the early skip).
    expect(result.summary).not.toContain('skipping');
  });

  it('returns score 100 and no issues for a clean, fully-hygienic flag config', async () => {
    const context = mockContext(['flags.json', 'src/checkout.ts'], {
      'flags.json': JSON.stringify({
        newCheckout: { enabled: true, percentage: 100, expires: '2026-12-01' },
      }),
      'src/checkout.ts': "if (isFeatureEnabled('newCheckout')) { doCheckout(); }",
    });

    const result = await aspect.run(context);
    expect(result.issues).toHaveLength(0);
    expect(result.score).toBe(100);
  });

  describe('pull request mode', () => {
    const mockPrContext = (
      files: Array<string>,
      fileContentMap: Record<string, string>,
      diff: string,
    ): AuditContext =>
      ({
        projectRoot: '/test',
        files: Object.keys(fileContentMap),
        isPullRequestMode: true,
        readFile: async (filePath: string) => fileContentMap[filePath] ?? '',
        fileExists: async () => false,
        getChangedFiles: async () => files,
        getDiff: async () => diff,
      }) as unknown as AuditContext;

    it('only reports issues within the changed line ranges', async () => {
      const flagsJsonContent = ['{', '  "oldFlag": true,', '  "newFlag": true', '}'].join('\n');

      const diff = [
        'diff --git a/flags.json b/flags.json',
        '--- a/flags.json',
        '+++ b/flags.json',
        '@@ -1,3 +1,4 @@',
        ' {',
        '   "oldFlag": true,',
        '+  "newFlag": true',
        ' }',
      ].join('\n');

      const context = mockPrContext(
        ['flags.json'],
        { 'flags.json': flagsJsonContent, 'src/checkout.ts': '' },
        diff,
      );

      const result = await aspect.run(context);
      const alwaysOnIssues = result.issues.filter((issue) => issue.message.includes('always-on'));
      expect(alwaysOnIssues).toHaveLength(1);
      expect(alwaysOnIssues[0]?.line).toBe(3);
    });

    it('anchors a missing-from-config issue to the newly added occurrence, not an earlier unchanged one', async () => {
      const checkoutContent = [
        "if (isFeatureEnabled('unknownFlag')) { legacyPath(); }",
        '',
        "if (isFeatureEnabled('unknownFlag')) { newPath(); }",
      ].join('\n');

      const diff = [
        'diff --git a/src/checkout.ts b/src/checkout.ts',
        '--- a/src/checkout.ts',
        '+++ b/src/checkout.ts',
        '@@ -1,1 +1,3 @@',
        " if (isFeatureEnabled('unknownFlag')) { legacyPath(); }",
        '+',
        "+if (isFeatureEnabled('unknownFlag')) { newPath(); }",
      ].join('\n');

      const context = mockPrContext(
        ['src/checkout.ts'],
        {
          'flags.json': JSON.stringify({
            newCheckout: { enabled: true, percentage: 50, expires: '2026-12-01' },
          }),
          'src/checkout.ts': checkoutContent,
        },
        diff,
      );

      const result = await aspect.run(context);
      const missingIssue = result.issues.find((issue) =>
        issue.message.includes('not defined in the flag config'),
      );
      expect(missingIssue).toBeDefined();
      expect(missingIssue?.line).toBe(3);
    });
  });
});
