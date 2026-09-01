import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  applyFailureGates,
  formatIssueLocation,
  getSeverityColor,
  getStagedFiles,
  installHook,
  isFastModeEligible,
  severityAtLeast,
} from './precommitAudit';
import { type AspectMetadata } from '../config/aspects';
import { type AspectId, type AuditAspect, type AuditIssue } from '../types';

const execFileAsync = promisify(execFile);

function buildAspect(overrides: Partial<AspectMetadata> = {}): AspectMetadata {
  return {
    id: 'test-aspect' as AspectId,
    name: 'Test Aspect',
    description: 'A test aspect',
    value: 'test-aspect',
    category: 'quality',
    isPullRequestRelevant: true,
    create: (): AuditAspect => ({
      id: 'test-aspect' as AspectId,
      name: 'Test Aspect',
      run: () =>
        Promise.resolve({
          aspectId: 'test-aspect' as AspectId,
          aspectName: 'Test Aspect',
          score: 100,
          summary: '',
          details: '',
          issues: [],
        }),
    }),
    ...overrides,
  };
}

describe('isFastModeEligible', () => {
  it('accepts a PR-relevant aspect with no Docker/local-tooling/AI requirement', () => {
    expect(isFastModeEligible(buildAspect())).toBe(true);
  });

  it('rejects an aspect that is not PR-relevant', () => {
    expect(isFastModeEligible(buildAspect({ isPullRequestRelevant: false }))).toBe(false);
  });

  it('rejects a Docker-required aspect', () => {
    expect(isFastModeEligible(buildAspect({ isDockerRequired: true }))).toBe(false);
  });

  it('rejects an aspect requiring local tooling', () => {
    expect(isFastModeEligible(buildAspect({ isLocalToolingRequired: true }))).toBe(false);
  });

  it('rejects an aspect explicitly excluded as slow (network/build dependent)', () => {
    expect(isFastModeEligible(buildAspect({ id: 'bundle-budget' as AspectId }))).toBe(false);
    expect(
      isFastModeEligible(buildAspect({ id: 'transitive-vulnerability-depth' as AspectId })),
    ).toBe(false);
  });

  it('rejects an aspect that requires AI', () => {
    const aspect = buildAspect({
      create: (): AuditAspect => ({
        id: 'test-aspect' as AspectId,
        name: 'Test Aspect',
        aiMode: 'required',
        run: () =>
          Promise.resolve({
            aspectId: 'test-aspect' as AspectId,
            aspectName: 'Test Aspect',
            score: 100,
            summary: '',
            details: '',
            issues: [],
          }),
      }),
    });
    expect(isFastModeEligible(aspect)).toBe(false);
  });
});

describe('severityAtLeast', () => {
  it('treats a severity as at least itself', () => {
    expect(severityAtLeast('high', 'high')).toBe(true);
  });

  it('treats a more severe issue as satisfying a lower threshold', () => {
    expect(severityAtLeast('critical', 'high')).toBe(true);
  });

  it('treats a less severe issue as not satisfying a higher threshold', () => {
    expect(severityAtLeast('low', 'high')).toBe(false);
  });
});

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
});
