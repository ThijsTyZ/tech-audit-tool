import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  addFalsePositive,
  applyFalsePositiveSuppression,
  type FalsePositiveEntry,
  loadFalsePositives,
} from './FalsePositives';
import { type AspectId, type AuditIssue, type AuditResult } from '../types';
import { computeIssueFingerprint } from '../utils/issueFingerprint';

const exampleAspectId = 'example' as AspectId;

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
        aspectId: exampleAspectId,
        aspectName: 'Example',
        score: 80,
        summary: 'summary',
        details: 'details',
        issues,
      },
    ],
  };
}

function makeEntry(
  fingerprint: string,
  overrides: Partial<FalsePositiveEntry> = {},
): FalsePositiveEntry {
  return {
    fingerprint,
    reason: 'Not applicable here',
    markedBy: 'octocat',
    markedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('applyFalsePositiveSuppression', () => {
  it('returns the result unchanged when there are no entries', () => {
    const result = makeResult([makeIssue('a')]);
    const suppression = applyFalsePositiveSuppression(result, []);
    expect(suppression.result).toBe(result);
    expect(suppression.suppressedCount).toBe(0);
  });

  it('suppresses only the issue matching a marked fingerprint', () => {
    const result = makeResult([makeIssue('a'), makeIssue('b')]);
    const fingerprintA = computeIssueFingerprint(exampleAspectId, makeIssue('a'));

    const suppression = applyFalsePositiveSuppression(result, [makeEntry(fingerprintA)]);

    expect(suppression.suppressedCount).toBe(1);
    const remaining = suppression.result.aspects[0]?.issues ?? [];
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.message).toBe('b');
  });

  it('leaves aspect and overall scores untouched', () => {
    const result = makeResult([makeIssue('a')]);
    const fingerprint = computeIssueFingerprint(exampleAspectId, makeIssue('a'));

    const suppression = applyFalsePositiveSuppression(result, [makeEntry(fingerprint)]);

    expect(suppression.result.overallScore).toBe(80);
    expect(suppression.result.aspects[0]?.score).toBe(80);
  });
});

describe('false-positives file round-trip', () => {
  let directory: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'false-positives-test-'));
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('returns undefined when no false-positives file exists', async () => {
    expect(await loadFalsePositives(directory)).toBeUndefined();
  });

  it('records and reloads an entry so re-running suppresses it', async () => {
    const result = makeResult([makeIssue('a'), makeIssue('b')]);
    const fingerprintA = computeIssueFingerprint(exampleAspectId, makeIssue('a'));

    const { count } = await addFalsePositive(directory, makeEntry(fingerprintA));
    expect(count).toBe(1);

    const entries = await loadFalsePositives(directory);
    expect(entries).toBeDefined();

    const suppression = applyFalsePositiveSuppression(result, entries ?? []);
    const remaining = suppression.result.aspects[0]?.issues ?? [];
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.message).toBe('b');
  });

  it('replaces an existing entry for the same fingerprint instead of duplicating it', async () => {
    await addFalsePositive(directory, makeEntry('abc123', { reason: 'first reason' }));
    const { count } = await addFalsePositive(
      directory,
      makeEntry('abc123', { reason: 'updated reason' }),
    );

    expect(count).toBe(1);
    const entries = await loadFalsePositives(directory);
    expect(entries).toHaveLength(1);
    expect(entries?.[0]?.reason).toBe('updated reason');
  });

  it('honours a custom false-positives path', async () => {
    await addFalsePositive(directory, makeEntry('abc123'), 'custom/false-positives.json');

    expect(await loadFalsePositives(directory, 'custom/false-positives.json')).toBeDefined();
    expect(await loadFalsePositives(directory)).toBeUndefined();
  });

  it('warns and returns an empty array when the file is invalid JSON', async () => {
    const filePath = path.join(directory, '.techauditrc.falsepositives.json');
    await writeFile(filePath, '{ not valid json', 'utf8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const entries = await loadFalsePositives(directory);

    expect(entries).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('not valid JSON'));
    warnSpy.mockRestore();
  });

  it('warns and returns an empty array when the entries field is missing', async () => {
    const filePath = path.join(directory, '.techauditrc.falsepositives.json');
    await writeFile(filePath, JSON.stringify({ version: 1 }), 'utf8');
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const entries = await loadFalsePositives(directory);

    expect(entries).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('no "entries" array'));
    warnSpy.mockRestore();
  });

  it('drops malformed entries while keeping valid ones', async () => {
    const filePath = path.join(directory, '.techauditrc.falsepositives.json');
    await writeFile(
      filePath,
      JSON.stringify({
        version: 1,
        entries: [makeEntry('valid'), { fingerprint: 'missing-fields' }],
      }),
      'utf8',
    );

    const entries = await loadFalsePositives(directory);

    expect(entries).toHaveLength(1);
    expect(entries?.[0]?.fingerprint).toBe('valid');
  });
});
