import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  runLiveDiagnostics,
  selectLiveAspects,
  toExecutionFailures,
  toLiveDiagnostics,
  toProjectRelativePath,
} from './LiveDiagnostics';
import { type AspectMetadata } from '../config/aspects';
import {
  type AspectId,
  type AspectResult,
  type AuditIssue,
  type AuditResult,
  type AuditAspect,
} from '../types';

function buildAspectMetadata(overrides: Partial<AspectMetadata> = {}): AspectMetadata {
  const id = (overrides.id ?? 'fast-aspect') as AspectId;
  return {
    id,
    name: 'Fast Aspect',
    description: 'A fast aspect',
    value: id,
    category: 'quality',
    isPullRequestRelevant: true,
    create: (): AuditAspect => ({
      id,
      name: 'Fast Aspect',
      run: () =>
        Promise.resolve({
          aspectId: id,
          aspectName: 'Fast Aspect',
          score: 100,
          summary: '',
          details: '',
          issues: [],
        }),
    }),
    ...overrides,
  };
}

function buildResult(issues: ReadonlyArray<AuditIssue>): AuditResult {
  const aspect: AspectResult = {
    aspectId: 'todo-comments' as AspectId,
    aspectName: 'TODO Comments',
    score: 80,
    summary: '',
    details: '',
    issues,
  };
  return {
    projectName: 'test',
    timestamp: '2026-01-01T00:00:00',
    aspects: [aspect],
    overallScore: 80,
  };
}

describe('toProjectRelativePath', () => {
  it('leaves a project-relative path unchanged', () => {
    expect(toProjectRelativePath('/project', 'src/app.ts')).toBe('src/app.ts');
  });

  it('makes an absolute path relative to the project root', () => {
    expect(toProjectRelativePath('/project', '/project/src/app.ts')).toBe('src/app.ts');
  });

  it('normalizes a dot-prefixed path', () => {
    expect(toProjectRelativePath('/project', './src/app.ts')).toBe('src/app.ts');
  });
});

describe('selectLiveAspects', () => {
  const alwaysRelevant = (): boolean => true;

  it('defaults to the fast-mode subset', () => {
    const aspects = [
      buildAspectMetadata({ id: 'fast' as AspectId }),
      buildAspectMetadata({ id: 'slow' as AspectId, isDockerRequired: true }),
    ];

    expect(selectLiveAspects(aspects, alwaysRelevant, {}).map((aspect) => aspect.id)).toEqual([
      'fast',
    ]);
  });

  it('honours an explicit aspect selection, including non-fast aspects', () => {
    const aspects = [
      buildAspectMetadata({ id: 'fast' as AspectId }),
      buildAspectMetadata({ id: 'tooling' as AspectId, isLocalToolingRequired: true }),
    ];

    expect(
      selectLiveAspects(aspects, alwaysRelevant, {}, ['tooling']).map((aspect) => aspect.id),
    ).toEqual(['tooling']);
  });

  it('never selects a project-wide aspect, even when requested explicitly', () => {
    const aspects = [buildAspectMetadata({ id: 'security-headers' as AspectId })];

    expect(selectLiveAspects(aspects, alwaysRelevant, {}, ['security-headers'])).toEqual([]);
  });

  it('drops aspects the project profile considers irrelevant', () => {
    const aspects = [
      buildAspectMetadata({ id: 'fast' as AspectId }),
      buildAspectMetadata({ id: 'irrelevant' as AspectId }),
    ];

    expect(
      selectLiveAspects(aspects, (aspect) => aspect.id !== 'irrelevant', {}).map(
        (aspect) => aspect.id,
      ),
    ).toEqual(['fast']);
  });

  it('applies the project config enabled/disabled lists', () => {
    const aspects = [
      buildAspectMetadata({ id: 'kept' as AspectId }),
      buildAspectMetadata({ id: 'dropped' as AspectId }),
    ];

    expect(
      selectLiveAspects(aspects, alwaysRelevant, {
        aspects: { disabled: ['dropped'] },
      }).map((aspect) => aspect.id),
    ).toEqual(['kept']);

    expect(
      selectLiveAspects(aspects, alwaysRelevant, {
        aspects: { enabled: ['dropped'] },
      }).map((aspect) => aspect.id),
    ).toEqual(['dropped']);
  });
});

describe('toLiveDiagnostics', () => {
  const projectRoot = '/project';

  it('keeps only findings that belong to the analysed files', () => {
    const result = buildResult([
      { severity: 'medium', message: 'In scope', filePath: 'src/app.ts', line: 12 },
      { severity: 'medium', message: 'Other file', filePath: 'src/other.ts', line: 3 },
      { severity: 'medium', message: 'Project level' },
    ]);

    const diagnostics = toLiveDiagnostics(result, projectRoot, ['src/app.ts']);

    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]?.message).toBe('In scope');
    expect(diagnostics[0]?.line).toBe(12);
    expect(diagnostics[0]?.aspectName).toBe('TODO Comments');
  });

  it('matches absolute analysed paths against relative issue paths', () => {
    const result = buildResult([
      { severity: 'low', message: 'Absolute match', filePath: 'src/app.ts' },
    ]);

    expect(toLiveDiagnostics(result, projectRoot, ['/project/src/app.ts'])).toHaveLength(1);
  });

  it('drops findings below the minimum severity', () => {
    const result = buildResult([
      { severity: 'info', message: 'Noise', filePath: 'src/app.ts' },
      { severity: 'high', message: 'Signal', filePath: 'src/app.ts' },
    ]);

    const diagnostics = toLiveDiagnostics(result, projectRoot, ['src/app.ts'], 'medium');

    expect(diagnostics.map((diagnostic) => diagnostic.message)).toEqual(['Signal']);
  });

  it('falls back to line 1 and carries the recommendation through', () => {
    const result = buildResult([
      {
        severity: 'low',
        message: 'No line',
        filePath: 'src/app.ts',
        recommendation: 'Resolve the TODO',
      },
    ]);

    const diagnostics = toLiveDiagnostics(result, projectRoot, ['src/app.ts']);

    expect(diagnostics[0]?.line).toBe(1);
    expect(diagnostics[0]?.recommendation).toBe('Resolve the TODO');
  });
});

describe('toExecutionFailures', () => {
  it('collects aspects that failed to run', () => {
    const result = buildResult([
      {
        severity: 'critical',
        message: "Aspect 'TODO Comments' timed out after 15s",
        isExecutionFailure: true,
      },
      { severity: 'high', message: 'An ordinary finding', filePath: 'src/app.ts' },
    ]);

    expect(toExecutionFailures(result)).toEqual([
      {
        aspectId: 'todo-comments',
        aspectName: 'TODO Comments',
        message: "Aspect 'TODO Comments' timed out after 15s",
      },
    ]);
  });

  it('collects aspects that threw or timed out and have no result', () => {
    const result = {
      ...buildResult([]),
      failedAspects: [
        {
          aspectId: 'secrets' as AspectId,
          aspectName: 'Secrets',
          reason: 'Timed out after 15s',
          isTimeout: true,
        },
        {
          aspectId: 'naming-analysis' as AspectId,
          aspectName: 'Naming Analysis',
          reason: 'boom',
          isTimeout: false,
        },
      ],
    };

    expect(toExecutionFailures(result)).toEqual([
      {
        aspectId: 'secrets',
        aspectName: 'Secrets',
        message: 'Aspect execution timed out: Timed out after 15s',
      },
      {
        aspectId: 'naming-analysis',
        aspectName: 'Naming Analysis',
        message: 'Aspect execution failed: boom',
      },
    ]);
  });

  it('returns nothing when every aspect ran', () => {
    const result = buildResult([{ severity: 'low', message: 'A finding', filePath: 'src/app.ts' }]);

    expect(toExecutionFailures(result)).toEqual([]);
  });
});

describe('runLiveDiagnostics', () => {
  let projectRoot: string;

  beforeEach(async () => {
    projectRoot = await mkdtemp(path.join(tmpdir(), 'live-diagnostics-'));
    await writeFile(path.join(projectRoot, 'package.json'), JSON.stringify({ name: 'fixture' }));
  });

  afterEach(async () => {
    await rm(projectRoot, { recursive: true, force: true });
  });

  it('reports diagnostics for a file that has action-item comments', async () => {
    await writeFile(
      path.join(projectRoot, 'bad.ts'),
      ['export const value = 1;', '// FIXME: this is broken', ''].join('\n'),
    );

    const result = await runLiveDiagnostics({
      projectRoot,
      filePaths: ['bad.ts'],
      aspectIds: ['todo-comments'],
    });

    expect(result.aspectIds).toEqual(['todo-comments']);
    expect(result.diagnostics.length).toBeGreaterThan(0);
    expect(result.diagnostics[0]?.filePath).toBe('bad.ts');
    expect(result.diagnostics[0]?.line).toBe(2);
    expect(result.diagnostics[0]?.aspectId).toBe('todo-comments');
  });

  it('reports nothing for a clean file', async () => {
    await writeFile(
      path.join(projectRoot, 'clean.ts'),
      ['export const value = 1;', '// Documented behaviour, nothing pending', ''].join('\n'),
    );

    const result = await runLiveDiagnostics({
      projectRoot,
      filePaths: ['clean.ts'],
      aspectIds: ['todo-comments'],
    });

    expect(result.diagnostics).toEqual([]);
  });

  it('returns an empty result when no files are given', async () => {
    const result = await runLiveDiagnostics({ projectRoot, filePaths: [] });

    expect(result).toEqual({
      diagnostics: [],
      aspectIds: [],
      overallScore: 100,
      executionFailures: [],
    });
  });

  it('returns an empty result when the selection matches no aspect', async () => {
    await writeFile(path.join(projectRoot, 'bad.ts'), '// TODO: something\n');

    const result = await runLiveDiagnostics({
      projectRoot,
      filePaths: ['bad.ts'],
      aspectIds: ['does-not-exist'],
    });

    expect(result.diagnostics).toEqual([]);
    expect(result.aspectIds).toEqual([]);
    expect(result.executionFailures).toEqual([]);
  });
});
