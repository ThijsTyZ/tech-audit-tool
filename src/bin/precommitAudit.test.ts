import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyFailureGates,
  applyResultGates,
  formatIssueLocation,
  getSeverityColor,
  getStagedFiles,
  installHook,
} from './precommitAudit';
import {
  type AspectId,
  type AuditCategory,
  type AuditIssue,
  type AuditResult,
  type FailedAspect,
} from '../types';

const execFileAsync = promisify(execFile);

describe('getSeverityColor', () => {
  it('uses the same color for critical and high severities', () => {
    expect(getSeverityColor('critical')).toBe(getSeverityColor('high'));
  });

  it('uses a distinct color for medium severity', () => {
    expect(getSeverityColor('medium')).not.toBe(getSeverityColor('high'));
  });

  it('falls back to a neutral color for low/info severities', () => {
    expect(getSeverityColor('low')).toBe(getSeverityColor('info'));
  });
});

describe('formatIssueLocation', () => {
  it('returns an empty string when the issue has no file path', () => {
    const issue: AuditIssue = { severity: 'low', message: 'test' };
    expect(formatIssueLocation(issue)).toBe('');
  });

  it('includes the file path without a line suffix when no line is set', () => {
    const issue: AuditIssue = { severity: 'low', message: 'test', filePath: 'src/index.ts' };
    expect(formatIssueLocation(issue)).toContain('src/index.ts');
    expect(formatIssueLocation(issue)).not.toContain(':');
  });

  it('includes the line number when set', () => {
    const issue: AuditIssue = {
      severity: 'low',
      message: 'test',
      filePath: 'src/index.ts',
      line: 42,
    };
    expect(formatIssueLocation(issue)).toContain('src/index.ts:42');
  });
});

describe('applyFailureGates', () => {
  beforeEach(() => {
    process.exitCode = undefined;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('does not set an exit code when no gates are configured', () => {
    applyFailureGates(90, [], {});
    expect(process.exitCode).toBeUndefined();
  });

  it('sets exit code 1 when the score is below --fail-under', () => {
    applyFailureGates(50, [], { failUnder: '70' });
    expect(process.exitCode).toBe(1);
  });

  it('does not fail when the score meets --fail-under', () => {
    applyFailureGates(70, [], { failUnder: '70' });
    expect(process.exitCode).toBeUndefined();
  });

  it('sets exit code 1 when an issue meets the --fail-on severity threshold', () => {
    const issues: ReadonlyArray<AuditIssue> = [{ severity: 'critical', message: 'bad' }];
    applyFailureGates(100, issues, { failOn: 'high' });
    expect(process.exitCode).toBe(1);
  });

  it('does not fail when no issue meets the --fail-on severity threshold', () => {
    const issues: ReadonlyArray<AuditIssue> = [{ severity: 'low', message: 'minor' }];
    applyFailureGates(100, issues, { failOn: 'high' });
    expect(process.exitCode).toBeUndefined();
  });

  it('warns and does not fail on an invalid --fail-on value', () => {
    const issues: ReadonlyArray<AuditIssue> = [{ severity: 'critical', message: 'bad' }];
    applyFailureGates(100, issues, { failOn: 'not-a-severity' });
    expect(process.exitCode).toBeUndefined();
    expect(console.warn).toHaveBeenCalled();
  });
});

describe('applyResultGates', () => {
  const failedSecurityCheck: FailedAspect = {
    aspectId: 'secrets' as AspectId,
    aspectName: 'Secrets',
    reason: 'Timed out after 180s',
    isTimeout: true,
  };
  const failedQualityCheck: FailedAspect = {
    aspectId: 'todo-comments' as AspectId,
    aspectName: 'TODO Comments',
    reason: 'boom',
    isTimeout: false,
  };
  const aspectCategories = new Map<AspectId, AuditCategory>([
    [failedSecurityCheck.aspectId, 'security'],
    [failedQualityCheck.aspectId, 'quality'],
  ]);

  function makeResult(failedAspects: ReadonlyArray<FailedAspect>, hasResult = true): AuditResult {
    return {
      projectName: 'test-project',
      timestamp: '2026-11-14T12:00:00',
      overallScore: hasResult ? 100 : 0,
      aspects: hasResult
        ? [
            {
              aspectId: 'prettier' as AspectId,
              aspectName: 'Prettier',
              score: 100,
              summary: '',
              details: '',
              issues: [],
            },
          ]
        : [],
      failedAspects,
    };
  }

  beforeEach(() => {
    process.exitCode = undefined;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.exitCode = undefined;
    vi.restoreAllMocks();
  });

  it('blocks the commit when a security check failed although the score is perfect', () => {
    applyResultGates(makeResult([failedSecurityCheck]), {}, aspectCategories, { failOn: 'high' });

    expect(process.exitCode).toBe(3);
    expect(console.error).toHaveBeenCalledWith(
      expect.stringContaining('Aspect "Secrets" did not run'),
    );
  });

  it('only warns about a failed non-security check by default', () => {
    applyResultGates(makeResult([failedQualityCheck]), {}, aspectCategories, { failOn: 'high' });

    expect(process.exitCode).toBeUndefined();
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining('Aspect "TODO Comments" did not run'),
    );
  });

  it('honours an explicit gate.onAspectFailure', () => {
    applyResultGates(
      makeResult([failedQualityCheck]),
      { gate: { onAspectFailure: 'fail' } },
      aspectCategories,
      {},
    );
    expect(process.exitCode).toBe(3);

    process.exitCode = undefined;
    applyResultGates(
      makeResult([failedSecurityCheck]),
      { gate: { onAspectFailure: 'ignore' } },
      aspectCategories,
      {},
    );
    expect(process.exitCode).toBeUndefined();
  });

  it('blocks with the aspect failure code, not a score failure, when no check produced a result', () => {
    applyResultGates(
      makeResult([failedQualityCheck], false),
      { gate: { onAspectFailure: 'ignore' } },
      aspectCategories,
      { failUnder: '80' },
    );

    expect(process.exitCode).toBe(3);
    expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining('--fail-under'));
  });
});

describe('getStagedFiles', () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(path.join(tmpdir(), 'precommit-staged-'));
    await execFileAsync('git', ['init'], { cwd: projectRoot });
    await execFileAsync('git', ['config', 'user.email', 'test@example.com'], {
      cwd: projectRoot,
    });
    await execFileAsync('git', ['config', 'user.name', 'Test'], { cwd: projectRoot });
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('returns an empty array when nothing is staged', async () => {
    const files = await getStagedFiles(projectRoot);
    expect(files).toEqual([]);
  });

  it('returns the staged file path after `git add`', async () => {
    await writeFile(path.join(projectRoot, 'index.ts'), 'export const a = 1;\n');
    await execFileAsync('git', ['add', 'index.ts'], { cwd: projectRoot });

    const files = await getStagedFiles(projectRoot);
    expect(files).toEqual(['index.ts']);
  });

  it('does not include unstaged changes', async () => {
    await writeFile(path.join(projectRoot, 'staged.ts'), 'export const a = 1;\n');
    await execFileAsync('git', ['add', 'staged.ts'], { cwd: projectRoot });
    await writeFile(path.join(projectRoot, 'unstaged.ts'), 'export const b = 2;\n');

    const files = await getStagedFiles(projectRoot);
    expect(files).toEqual(['staged.ts']);
  });
});

describe('installHook', () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(path.join(tmpdir(), 'precommit-install-'));
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  it('creates a .git/hooks/pre-commit script when there is no Husky setup', async () => {
    await import('node:fs/promises').then(async (fs) => {
      await fs.mkdir(path.join(projectRoot, '.git', 'hooks'), { recursive: true });
    });

    await installHook(projectRoot);

    const fs = await import('node:fs/promises');
    const content = await fs.readFile(
      path.join(projectRoot, '.git', 'hooks', 'pre-commit'),
      'utf8',
    );
    expect(content).toContain('npx tech-audit-precommit');
  });

  it('appends to the existing Husky pre-commit hook when .husky exists', async () => {
    const fs = await import('node:fs/promises');
    await fs.mkdir(path.join(projectRoot, '.husky'), { recursive: true });
    await fs.writeFile(
      path.join(projectRoot, '.husky', 'pre-commit'),
      '#!/bin/sh\nnpm run lint-staged\n',
    );

    await installHook(projectRoot);

    const content = await fs.readFile(path.join(projectRoot, '.husky', 'pre-commit'), 'utf8');
    expect(content).toContain('npm run lint-staged');
    expect(content).toContain('npx tech-audit-precommit');
  });

  it('does not duplicate the hook command when installed twice', async () => {
    const fs = await import('node:fs/promises');
    await fs.mkdir(path.join(projectRoot, '.husky'), { recursive: true });
    await fs.writeFile(path.join(projectRoot, '.husky', 'pre-commit'), '#!/bin/sh\n');

    await installHook(projectRoot);
    await installHook(projectRoot);

    const content = await fs.readFile(path.join(projectRoot, '.husky', 'pre-commit'), 'utf8');
    const occurrences = content.split('npx tech-audit-precommit').length - 1;
    expect(occurrences).toBe(1);
  });

  it('installs into the main repository hooks directory from a git worktree', async () => {
    const fs = await import('node:fs/promises');
    const repository = path.join(projectRoot, 'repository');
    const worktree = path.join(projectRoot, 'worktree');
    await fs.mkdir(repository);
    const git = async (cwd: string, ...gitArguments: ReadonlyArray<string>): Promise<void> => {
      await execFileAsync(
        'git',
        ['-c', 'user.name=Test', '-c', 'user.email=test@example.com', ...gitArguments],
        {
          cwd,
        },
      );
    };
    await git(repository, 'init', '--quiet');
    await git(repository, 'commit', '--quiet', '--allow-empty', '-m', 'initial');
    await git(repository, 'worktree', 'add', '--quiet', worktree);

    // In a worktree `.git` is a file, so `.git/hooks/pre-commit` cannot be written.
    await installHook(worktree);

    const content = await fs.readFile(path.join(repository, '.git', 'hooks', 'pre-commit'), 'utf8');
    expect(content).toContain('npx tech-audit-precommit');
  });
});
