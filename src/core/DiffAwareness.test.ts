import { describe, expect, it, vi } from 'vitest';

import { applyDiffAwareness } from './DiffAwareness';
import {
  type AspectId,
  type AspectResult,
  type AuditContext,
  type AuditIssue,
  type DiffAwareMode,
} from '../types';

// Changes src/app.ts lines 10-12; src/other.ts is untouched.
const syntheticDiff = [
  'diff --git a/src/app.ts b/src/app.ts',
  '--- a/src/app.ts',
  '+++ b/src/app.ts',
  '@@ -10,1 +10,3 @@',
  '+const first = 1;',
  '+const second = 2;',
  '+const third = 3;',
].join('\n');

function makeContext(overrides: Partial<AuditContext> = {}, mode?: DiffAwareMode): AuditContext {
  return {
    projectRoot: '/repo',
    files: [],
    config: mode === undefined ? {} : { diffAware: { mode } },
    isPullRequestMode: true,
    getChangedFiles: vi.fn().mockResolvedValue([]),
    getDiff: vi.fn().mockResolvedValue(syntheticDiff),
    readFile: vi.fn().mockRejectedValue(new Error('not found')),
    fileExists: vi.fn().mockResolvedValue(false),
    getFileSize: vi.fn().mockRejectedValue(new Error('not found')),
    execCommand: vi.fn().mockResolvedValue(''),
    execCommandWithArgs: vi.fn().mockResolvedValue(''),
    ...overrides,
  } as unknown as AuditContext;
}

function makeResult(issues: ReadonlyArray<AuditIssue>): AspectResult {
  return {
    aspectId: 'test-aspect' as AspectId,
    aspectName: 'Test Aspect',
    score: 80,
    summary: 'Test summary',
    details: 'Test details',
    issues,
  };
}

describe('applyDiffAwareness', () => {
  it('should keep full severity for issues on changed lines', async () => {
    const results = await applyDiffAwareness(
      [makeResult([{ severity: 'high', message: 'In diff', filePath: 'src/app.ts', line: 11 }])],
      makeContext(),
    );

    expect(results[0]?.issues[0]?.severity).toBe('high');
    expect(results[0]?.issues[0]?.details).toBeUndefined();
    expect(results[0]?.details).toBe('Test details');
  });

  it('should demote issues on unchanged lines of a changed file by one step', async () => {
    const results = await applyDiffAwareness(
      [
        makeResult([
          { severity: 'critical', message: 'Old critical', filePath: 'src/app.ts', line: 50 },
        ]),
      ],
      makeContext(),
    );

    const issue = results[0]?.issues[0];
    expect(issue?.severity).toBe('high');
    expect(issue?.details).toContain('outside the PR diff');
    expect(issue?.details).toContain('demoted from critical');
    expect(results[0]?.details).toContain('demoted 1 pre-existing issue');
  });

  it('should demote issues in files the PR did not touch', async () => {
    const results = await applyDiffAwareness(
      [makeResult([{ severity: 'medium', message: 'Legacy', filePath: 'src/other.ts', line: 5 }])],
      makeContext(),
    );

    expect(results[0]?.issues[0]?.severity).toBe('low');
  });

  it('should keep info severity at info when demoting', async () => {
    const results = await applyDiffAwareness(
      [makeResult([{ severity: 'info', message: 'Note', filePath: 'src/other.ts', line: 5 }])],
      makeContext(),
    );

    expect(results[0]?.issues[0]?.severity).toBe('info');
  });

  it('should keep issues without a file path untouched for PR process aspects', async () => {
    const prResult: AspectResult = {
      aspectId: 'pr-size' as AspectId,
      aspectName: 'PR Size',
      score: 80,
      summary: 'PR Size summary',
      details: 'PR Size details',
      issues: [{ severity: 'critical', message: 'PR too large' }],
    };
    const results = await applyDiffAwareness([prResult], makeContext());

    expect(results[0]?.issues[0]?.severity).toBe('critical');
  });

  it('should demote project-level issues for non-PR aspects', async () => {
    const results = await applyDiffAwareness(
      [makeResult([{ severity: 'critical', message: 'Project-level finding' }])],
      makeContext(),
    );

    expect(results[0]?.issues[0]?.severity).toBe('high');
  });

  it('should never suppress or demote aspect execution failures', async () => {
    const results = await applyDiffAwareness(
      [
        makeResult([
          {
            severity: 'critical',
            message: 'Aspect execution timed out',
            isExecutionFailure: true,
          },
        ]),
      ],
      makeContext({}, 'suppress'),
    );

    expect(results[0]?.issues).toHaveLength(1);
    expect(results[0]?.issues[0]?.severity).toBe('critical');
  });

  it('should keep issues the aspect traced to the change at full severity', async () => {
    const results = await applyDiffAwareness(
      [
        makeResult([
          {
            severity: 'high',
            message: 'Required file deleted by this change',
            isIntroducedByChange: true,
          },
        ]),
      ],
      makeContext({}, 'suppress'),
    );

    expect(results[0]?.issues).toHaveLength(1);
    expect(results[0]?.issues[0]?.severity).toBe('high');
  });

  it('should keep file-level issues on a changed file untouched', async () => {
    const results = await applyDiffAwareness(
      [makeResult([{ severity: 'high', message: 'File-level', filePath: 'src/app.ts' }])],
      makeContext(),
    );

    expect(results[0]?.issues[0]?.severity).toBe('high');
  });

  it('should not modify the issue message so baseline fingerprints keep matching', async () => {
    const results = await applyDiffAwareness(
      [
        makeResult([
          { severity: 'high', message: 'Exact message', filePath: 'src/other.ts', line: 5 },
        ]),
      ],
      makeContext(),
    );

    expect(results[0]?.issues[0]?.message).toBe('Exact message');
  });

  it('should drop pre-existing issues entirely in suppress mode', async () => {
    const results = await applyDiffAwareness(
      [
        makeResult([
          { severity: 'high', message: 'In diff', filePath: 'src/app.ts', line: 11 },
          { severity: 'high', message: 'Legacy', filePath: 'src/other.ts', line: 5 },
        ]),
      ],
      makeContext({}, 'suppress'),
    );

    expect(results[0]?.issues).toHaveLength(1);
    expect(results[0]?.issues[0]?.message).toBe('In diff');
    expect(results[0]?.details).toContain('suppressed 1 pre-existing issue');
  });

  it('should leave results untouched in off mode without fetching the diff', async () => {
    const context = makeContext({}, 'off');
    const input = [
      makeResult([{ severity: 'high', message: 'Legacy', filePath: 'src/other.ts', line: 5 }]),
    ];

    const results = await applyDiffAwareness(input, context);

    expect(results).toBe(input);
    expect(context.getDiff).not.toHaveBeenCalled();
  });

  it('should leave results untouched when the diff is empty', async () => {
    const input = [
      makeResult([{ severity: 'high', message: 'Legacy', filePath: 'src/other.ts', line: 5 }]),
    ];

    const results = await applyDiffAwareness(
      input,
      makeContext({ getDiff: async (): Promise<string> => '' }),
    );

    expect(results).toBe(input);
  });

  it('should leave results untouched when fetching the diff fails', async () => {
    const input = [
      makeResult([{ severity: 'high', message: 'Legacy', filePath: 'src/other.ts', line: 5 }]),
    ];

    const results = await applyDiffAwareness(
      input,
      makeContext({
        getDiff: async (): Promise<string> => {
          throw new Error('git failed');
        },
      }),
    );

    expect(results).toBe(input);
  });

  it('should resolve diff paths against the monorepo root for workspace audits', async () => {
    const monorepoDiff = [
      'diff --git a/packages/app/src/app.ts b/packages/app/src/app.ts',
      '--- a/packages/app/src/app.ts',
      '+++ b/packages/app/src/app.ts',
      '@@ -10,1 +10,3 @@',
      '+const first = 1;',
      '+const second = 2;',
      '+const third = 3;',
    ].join('\n');

    const results = await applyDiffAwareness(
      [
        makeResult([
          { severity: 'high', message: 'In diff', filePath: 'src/app.ts', line: 11 },
          { severity: 'high', message: 'Legacy', filePath: 'src/app.ts', line: 50 },
        ]),
      ],
      makeContext({
        projectRoot: '/repo/packages/app',
        monorepoRoot: '/repo',
        getDiff: async (): Promise<string> => monorepoDiff,
      }),
    );

    expect(results[0]?.issues[0]?.severity).toBe('high');
    expect(results[0]?.issues[1]?.severity).toBe('medium');
  });
});
