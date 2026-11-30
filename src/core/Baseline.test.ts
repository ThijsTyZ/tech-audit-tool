import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { type AspectId, type AuditIssue, type AuditResult } from '../types';
import {
  applyBaselineSuppression,
  collectFingerprints,
  loadBaselineFingerprints,
  writeBaseline,
} from './Baseline';

function makeIssue(message: string, filePath = 'src/foo.ts'): AuditIssue {
  return { severity: 'medium', message, filePath, line: 1 };
}

function makeResult(issues: ReadonlyArray<AuditIssue>): AuditResult {
  return {
    projectName: 'demo',
    timestamp: '2026-01-01T00:00:00',
    overallScore: 80,
    aspects: [
      {
        aspectId: 'example' as AspectId,
        aspectName: 'Example',
        score: 80,
        summary: 'summary',
        details: 'details',
        issues,
      },
    ],
  };
}

describe('applyBaselineSuppression', () => {
  it('returns the result unchanged when the baseline is empty', () => {
    const result = makeResult([makeIssue('a')]);
    const suppression = applyBaselineSuppression(result, new Set());
    expect(suppression.result).toBe(result);
    expect(suppression.suppressedCount).toBe(0);
  });

  it('suppresses all issues that are in the baseline', () => {
    const result = makeResult([makeIssue('a'), makeIssue('b')]);
    const baselined = new Set(collectFingerprints(result));

    const suppression = applyBaselineSuppression(result, baselined);

    expect(suppression.suppressedCount).toBe(2);
    expect(suppression.result.aspects[0]?.issues).toHaveLength(0);
  });

  it('surfaces only the new issue when one is added after baselining', () => {
    const baselineResult = makeResult([makeIssue('a'), makeIssue('b')]);
    const baselined = new Set(collectFingerprints(baselineResult));

    const newResult = makeResult([makeIssue('a'), makeIssue('b'), makeIssue('c')]);
    const suppression = applyBaselineSuppression(newResult, baselined);

    expect(suppression.suppressedCount).toBe(2);
    const remaining = suppression.result.aspects[0]?.issues ?? [];
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.message).toBe('c');
  });

  it('leaves aspect and overall scores untouched', () => {
    const result = makeResult([makeIssue('a')]);
    const baselined = new Set(collectFingerprints(result));
    const suppression = applyBaselineSuppression(result, baselined);
    expect(suppression.result.overallScore).toBe(80);
    expect(suppression.result.aspects[0]?.score).toBe(80);
  });
});

describe('baseline file round-trip', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'baseline-test-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('returns undefined when no baseline file exists', async () => {
    expect(await loadBaselineFingerprints(directory)).toBeUndefined();
  });

  it('writes a baseline and reloads it so re-running yields zero issues', async () => {
    const result = makeResult([makeIssue('a'), makeIssue('b')]);

    const { count } = await writeBaseline(directory, result);
    expect(count).toBe(2);

    const baselined = await loadBaselineFingerprints(directory);
    expect(baselined).toBeDefined();

    const suppression = applyBaselineSuppression(result, baselined ?? new Set());
    expect(suppression.result.aspects[0]?.issues).toHaveLength(0);
  });

  it('honours a custom baseline path', async () => {
    const result = makeResult([makeIssue('a')]);
    await writeBaseline(directory, result, 'custom/baseline.json');

    expect(await loadBaselineFingerprints(directory, 'custom/baseline.json')).toBeDefined();
    expect(await loadBaselineFingerprints(directory)).toBeUndefined();
  });

  it('warns and returns an empty set when the baseline file is invalid JSON', async () => {
    const filePath = path.join(directory, '.techauditrc.baseline.json');
    await writeFile(filePath, '{ not valid json', 'utf8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const baselined = await loadBaselineFingerprints(directory);

    expect(baselined?.size).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('not valid JSON'));
    warnSpy.mockRestore();
  });

  it('warns and returns an empty set when the fingerprints field is missing', async () => {
    const filePath = path.join(directory, '.techauditrc.baseline.json');
    await writeFile(filePath, JSON.stringify({ version: 1 }), 'utf8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const baselined = await loadBaselineFingerprints(directory);

    expect(baselined?.size).toBe(0);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('no "fingerprints" array'));
    warnSpy.mockRestore();
  });

  it('treats a blank baseline path as unset and falls back to the default file', async () => {
    const result = makeResult([makeIssue('a')]);
    await writeBaseline(directory, result, ' '.repeat(3));

    // Written to the default file, so both blank and undefined paths resolve there.
    expect(await loadBaselineFingerprints(directory, ' '.repeat(3))).toBeDefined();
    expect(await loadBaselineFingerprints(directory)).toBeDefined();
  });
});
