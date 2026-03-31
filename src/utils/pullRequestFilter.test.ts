import path from 'node:path';
import { describe, it, expect, vi } from 'vitest';

import { type AspectId, type AuditContext, type AuditIssue, type AspectResult } from '../types';
import {
  applyPullRequestFilter,
  filterIssuesForPullRequest,
  isAspectResult,
  noPullRequestIssuesResult,
} from './pullRequestFilter';

const projectRoot = '/project/root';

function makeAspectId(value: string): AspectId {
  return value as AspectId;
}

function makeIssue(overrides: Partial<AuditIssue> = {}): AuditIssue {
  return {
    severity: 'medium',
    message: 'Test issue',
    ...overrides,
  };
}

function makeContext(changedFiles: ReadonlyArray<string>): AuditContext {
  return {
    projectRoot,
    files: [],
    config: {},
    isPullRequestMode: true,
    getChangedFiles: vi.fn().mockResolvedValue(changedFiles),
    getDiff: vi.fn().mockResolvedValue(''),
    readFile: vi.fn(),
    fileExists: vi.fn(),
    execCommand: vi.fn(),
    execCommandWithArgs: vi.fn(),
  } as unknown as AuditContext;
}

describe('filterIssuesForPullRequest', () => {
  it('should return empty result for empty issue list', () => {
    const result = filterIssuesForPullRequest([], ['/project/root/src/foo.ts'], projectRoot);
    expect(result.issues).toHaveLength(0);
    expect(result.errorCount).toBe(0);
    expect(result.warningCount).toBe(0);
  });

  it('should exclude issues without a filePath', () => {
    const issues: ReadonlyArray<AuditIssue> = [makeIssue(), makeIssue({ severity: 'high' })];

    const result = filterIssuesForPullRequest(issues, ['/project/root/src/foo.ts'], projectRoot);
    expect(result.issues).toHaveLength(0);
  });

  it('should include only issues whose resolved paths are in the changed files set', () => {
    const changedFiles = [path.join(projectRoot, 'src/foo.ts')];
    const issues: ReadonlyArray<AuditIssue> = [
      makeIssue({ filePath: 'src/foo.ts' }),
      makeIssue({ filePath: 'src/bar.ts' }),
    ];

    const result = filterIssuesForPullRequest(issues, changedFiles, projectRoot);
    expect(result.issues).toHaveLength(1);
    expect(result.issues[0]?.filePath).toBe('src/foo.ts');
  });

  it('should resolve relative file paths against projectRoot before matching', () => {
    const absolutePath = path.resolve(projectRoot, 'lib/util.ts');
    const changedFiles = [absolutePath];
    const issues: ReadonlyArray<AuditIssue> = [makeIssue({ filePath: 'lib/util.ts' })];

    const result = filterIssuesForPullRequest(issues, changedFiles, projectRoot);
    expect(result.issues).toHaveLength(1);
  });

  it('should return empty result when changed files list is empty', () => {
    const issues: ReadonlyArray<AuditIssue> = [makeIssue({ filePath: 'src/foo.ts' })];

    const result = filterIssuesForPullRequest(issues, [], projectRoot);
    expect(result.issues).toHaveLength(0);
    expect(result.errorCount).toBe(0);
    expect(result.warningCount).toBe(0);
  });

  it('should count issues with severity "low" as warnings', () => {
    const changedFiles = [path.join(projectRoot, 'src/foo.ts')];
    const issues: ReadonlyArray<AuditIssue> = [
      makeIssue({ filePath: 'src/foo.ts', severity: 'low' }),
      makeIssue({ filePath: 'src/foo.ts', severity: 'low' }),
    ];

    const result = filterIssuesForPullRequest(issues, changedFiles, projectRoot);
    expect(result.warningCount).toBe(2);
    expect(result.errorCount).toBe(0);
  });

  it('should count issues with severity other than "low" as errors', () => {
    const changedFiles = [path.join(projectRoot, 'src/foo.ts')];
    const issues: ReadonlyArray<AuditIssue> = [
      makeIssue({ filePath: 'src/foo.ts', severity: 'medium' }),
      makeIssue({ filePath: 'src/foo.ts', severity: 'high' }),
      makeIssue({ filePath: 'src/foo.ts', severity: 'critical' }),
      makeIssue({ filePath: 'src/foo.ts', severity: 'info' }),
    ];

    const result = filterIssuesForPullRequest(issues, changedFiles, projectRoot);
    expect(result.errorCount).toBe(4);
    expect(result.warningCount).toBe(0);
  });

  it('should correctly split mixed severity issues into errors and warnings', () => {
    const changedFiles = [path.join(projectRoot, 'src/foo.ts')];
    const issues: ReadonlyArray<AuditIssue> = [
      makeIssue({ filePath: 'src/foo.ts', severity: 'high' }),
      makeIssue({ filePath: 'src/foo.ts', severity: 'low' }),
      makeIssue({ filePath: 'src/foo.ts', severity: 'medium' }),
    ];

    const result = filterIssuesForPullRequest(issues, changedFiles, projectRoot);
    expect(result.errorCount).toBe(2);
    expect(result.warningCount).toBe(1);
  });
});

describe('noPullRequestIssuesResult', () => {
  it('should return an AspectResult with score 100 and no issues', () => {
    const aspectId = makeAspectId('test-aspect');
    const result = noPullRequestIssuesResult(aspectId, 'Test Aspect', 'lint');

    expect(result.score).toBe(100);
    expect(result.issues).toHaveLength(0);
    expect(result.aspectId).toBe(aspectId);
    expect(result.aspectName).toBe('Test Aspect');
  });

  it('should include the label in the summary', () => {
    const result = noPullRequestIssuesResult(makeAspectId('aspect'), 'Aspect', 'type-check');

    expect(result.summary).toContain('type-check');
  });

  it('should include a details message about modified files in this PR', () => {
    const result = noPullRequestIssuesResult(makeAspectId('aspect'), 'Aspect', 'lint');

    expect(result.details).toMatch(/PR/i);
  });
});

describe('applyPullRequestFilter', () => {
  it('should return a noPullRequestIssuesResult when no issues match changed files', async () => {
    const aspectId = makeAspectId('test-aspect');
    const context = makeContext(['/project/root/src/other.ts']);
    const issues: ReadonlyArray<AuditIssue> = [makeIssue({ filePath: 'src/foo.ts' })];

    const result = await applyPullRequestFilter(context, issues, aspectId, 'Test Aspect', 'lint');

    expect(isAspectResult(result)).toBe(true);
    const aspectResult = result as AspectResult;
    expect(aspectResult.score).toBe(100);
    expect(aspectResult.issues).toHaveLength(0);
  });

  it('should return a PullRequestFilteredResult when some issues match changed files', async () => {
    const changedFile = path.join(projectRoot, 'src/foo.ts');
    const context = makeContext([changedFile]);
    const issues: ReadonlyArray<AuditIssue> = [makeIssue({ filePath: 'src/foo.ts' })];

    const result = await applyPullRequestFilter(
      context,
      issues,
      makeAspectId('test'),
      'Test Aspect',
      'lint',
    );

    expect(isAspectResult(result)).toBe(false);
  });

  it('should call context.getChangedFiles to retrieve the changed files', async () => {
    const context = makeContext([]);
    await applyPullRequestFilter(context, [], makeAspectId('test'), 'Test Aspect', 'lint');

    expect(context.getChangedFiles).toHaveBeenCalledOnce();
  });

  it('should return a noPullRequestIssuesResult when the issue list is empty', async () => {
    const context = makeContext([path.join(projectRoot, 'src/foo.ts')]);

    const result = await applyPullRequestFilter(
      context,
      [],
      makeAspectId('test'),
      'Test Aspect',
      'lint',
    );

    expect(isAspectResult(result)).toBe(true);
  });
});

describe('isAspectResult', () => {
  it('should return true when the object has a "score" property (AspectResult)', () => {
    const aspectResult: AspectResult = {
      aspectId: makeAspectId('test'),
      aspectName: 'Test',
      score: 80,
      summary: 'Summary',
      details: 'Details',
      issues: [],
    };

    expect(isAspectResult(aspectResult)).toBe(true);
  });

  it('should return false when the object does not have a "score" property (PullRequestFilteredResult)', () => {
    const pullRequestFilteredResult = {
      issues: [],
      errorCount: 0,
      warningCount: 0,
    };

    expect(isAspectResult(pullRequestFilteredResult as Parameters<typeof isAspectResult>[0])).toBe(
      false,
    );
  });
});
