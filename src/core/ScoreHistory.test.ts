import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { type AspectId, type AuditResult } from '../types';
import {
  type ScoreHistoryFile,
  appendEntry,
  compareWithPrevious,
  createHistoryEntry,
  loadHistory,
  recordAndCompare,
  saveHistory,
} from './ScoreHistory';

function makeAspectId(value: string): AspectId {
  return value as AspectId;
}

function typeScriptAspects(
  typesMetrics: Readonly<Record<string, number>>,
  castingMetrics: Readonly<Record<string, number>>,
): AuditResult['aspects'] {
  return [
    {
      aspectId: makeAspectId('typescript-types'),
      aspectName: 'TypeScript Types',
      score: 90,
      summary: '',
      details: '',
      issues: [],
      metrics: typesMetrics,
    },
    {
      aspectId: makeAspectId('typescript-casting'),
      aspectName: 'TypeScript Casting',
      score: 90,
      summary: '',
      details: '',
      issues: [],
      metrics: castingMetrics,
    },
  ];
}

function makeResult(overrides?: Partial<AuditResult>): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2024-06-01T12:00:00',
    overallScore: 75,
    aspects: [
      {
        aspectId: makeAspectId('security'),
        aspectName: 'Security',
        score: 80,
        summary: 'Good',
        details: '',
        issues: [],
      },
      {
        aspectId: makeAspectId('quality'),
        aspectName: 'Quality',
        score: 70,
        summary: 'OK',
        details: '',
        issues: [],
      },
    ],
    ...overrides,
  };
}

describe('ScoreHistory', () => {
  describe('createHistoryEntry', () => {
    it('creates an entry from an audit result', () => {
      const result = makeResult();
      const entry = createHistoryEntry(result);

      expect(entry.timestamp).toBe('2024-06-01T12:00:00');
      expect(entry.overallScore).toBe(75);
      expect(entry.aspects).toHaveLength(2);
      expect(entry.aspects[0]?.aspectId).toBe('security');
      expect(entry.aspects[0]?.score).toBe(80);
      expect(entry.aspects[1]?.aspectId).toBe('quality');
      expect(entry.aspects[1]?.score).toBe(70);
    });

    it('omits techDebtHours when the result has no tech-debt estimate', () => {
      expect(createHistoryEntry(makeResult())).not.toHaveProperty('techDebtHours');
    });

    it('records techDebtHours from the result', () => {
      const entry = createHistoryEntry(
        makeResult({
          techDebt: {
            totalHours: 12,
            totalCost: 1020,
            currency: 'EUR',
            hourlyRate: 85,
            issueCount: 6,
            hoursBySeverity: {},
            hoursByCategory: {},
          },
        }),
      );
      expect(entry.techDebtHours).toBe(12);
    });
  });

  describe('appendEntry', () => {
    it('appends an entry to an empty history', () => {
      const history: ScoreHistoryFile = { entries: [] };
      const entry = createHistoryEntry(makeResult());
      const updated = appendEntry(history, entry);

      expect(updated.entries).toHaveLength(1);
      expect(updated.entries[0]?.overallScore).toBe(75);
    });

    it('appends an entry to existing history', () => {
      const history: ScoreHistoryFile = {
        entries: [createHistoryEntry(makeResult({ overallScore: 60 }))],
      };
      const entry = createHistoryEntry(makeResult({ overallScore: 75 }));
      const updated = appendEntry(history, entry);

      expect(updated.entries).toHaveLength(2);
      expect(updated.entries[0]?.overallScore).toBe(60);
      expect(updated.entries[1]?.overallScore).toBe(75);
    });
  });

  describe('compareWithPrevious', () => {
    it('returns undefined when history is empty (first run)', () => {
      const result = makeResult();
      const history: ScoreHistoryFile = { entries: [] };
      const comparison = compareWithPrevious(result, history);

      expect(comparison).toBeUndefined();
    });

    it('shows deltas per aspect for second run', () => {
      const previousResult = makeResult({
        timestamp: '2024-05-01T12:00:00',
        overallScore: 70,
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 75,
            summary: 'OK',
            details: '',
            issues: [],
          },
          {
            aspectId: makeAspectId('quality'),
            aspectName: 'Quality',
            score: 65,
            summary: 'OK',
            details: '',
            issues: [],
          },
        ],
      });

      const history: ScoreHistoryFile = { entries: [createHistoryEntry(previousResult)] };

      const currentResult = makeResult({
        overallScore: 75,
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 80,
            summary: 'Good',
            details: '',
            issues: [],
          },
          {
            aspectId: makeAspectId('quality'),
            aspectName: 'Quality',
            score: 70,
            summary: 'OK',
            details: '',
            issues: [],
          },
        ],
      });

      const comparison = compareWithPrevious(currentResult, history);

      expect(comparison).toBeDefined();
      expect(comparison?.overallDelta).toBe(5);
      expect(comparison?.previousOverallScore).toBe(70);
      expect(comparison?.aspectDeltas).toHaveLength(2);

      const securityDelta = comparison?.aspectDeltas.find((delta) => delta.aspectId === 'security');
      expect(securityDelta?.delta).toBe(5);
      expect(securityDelta?.status).toBe('improved');

      const qualityDelta = comparison?.aspectDeltas.find((delta) => delta.aspectId === 'quality');
      expect(qualityDelta?.delta).toBe(5);
      expect(qualityDelta?.status).toBe('improved');
    });

    it('computes the tech-debt hours delta when both runs have an estimate', () => {
      const techDebt = (totalHours: number): NonNullable<AuditResult['techDebt']> => ({
        totalHours,
        totalCost: totalHours * 85,
        currency: 'EUR',
        hourlyRate: 85,
        issueCount: 1,
        hoursBySeverity: {},
        hoursByCategory: {},
      });

      const history: ScoreHistoryFile = {
        entries: [createHistoryEntry(makeResult({ techDebt: techDebt(20) }))],
      };
      const comparison = compareWithPrevious(makeResult({ techDebt: techDebt(14) }), history);

      expect(comparison?.previousTechDebtHours).toBe(20);
      expect(comparison?.techDebtHoursDelta).toBe(-6);
    });

    it('leaves the tech-debt trend unset when the previous run had no estimate', () => {
      const history: ScoreHistoryFile = { entries: [createHistoryEntry(makeResult())] };
      const comparison = compareWithPrevious(
        makeResult({
          techDebt: {
            totalHours: 10,
            totalCost: 850,
            currency: 'EUR',
            hourlyRate: 85,
            issueCount: 1,
            hoursBySeverity: {},
            hoursByCategory: {},
          },
        }),
        history,
      );

      expect(comparison?.techDebtHoursDelta).toBeUndefined();
      expect(comparison?.previousTechDebtHours).toBeUndefined();
    });

    it('marks new aspects correctly', () => {
      const previousResult = makeResult({
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 80,
            summary: '',
            details: '',
            issues: [],
          },
        ],
      });
      const history: ScoreHistoryFile = { entries: [createHistoryEntry(previousResult)] };

      const currentResult = makeResult({
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 80,
            summary: '',
            details: '',
            issues: [],
          },
          {
            aspectId: makeAspectId('new-aspect'),
            aspectName: 'New Aspect',
            score: 90,
            summary: '',
            details: '',
            issues: [],
          },
        ],
      });

      const comparison = compareWithPrevious(currentResult, history);
      const newAspect = comparison?.aspectDeltas.find((delta) => delta.aspectId === 'new-aspect');

      expect(newAspect?.status).toBe('new');
      expect(newAspect?.previousScore).toBeUndefined();
      expect(newAspect?.delta).toBeUndefined();
    });

    it('marks removed aspects correctly', () => {
      const previousResult = makeResult({
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 80,
            summary: '',
            details: '',
            issues: [],
          },
          {
            aspectId: makeAspectId('old-aspect'),
            aspectName: 'Old Aspect',
            score: 60,
            summary: '',
            details: '',
            issues: [],
          },
        ],
      });
      const history: ScoreHistoryFile = { entries: [createHistoryEntry(previousResult)] };

      const currentResult = makeResult({
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 80,
            summary: '',
            details: '',
            issues: [],
          },
        ],
      });

      const comparison = compareWithPrevious(currentResult, history);
      const removed = comparison?.aspectDeltas.find((delta) => delta.aspectId === 'old-aspect');

      expect(removed?.status).toBe('removed');
      expect(removed?.previousScore).toBe(60);
    });

    it('marks unchanged aspects correctly', () => {
      const previousResult = makeResult({
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 80,
            summary: '',
            details: '',
            issues: [],
          },
        ],
      });
      const history: ScoreHistoryFile = { entries: [createHistoryEntry(previousResult)] };

      const currentResult = makeResult({
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 80,
            summary: '',
            details: '',
            issues: [],
          },
        ],
      });

      const comparison = compareWithPrevious(currentResult, history);
      const unchanged = comparison?.aspectDeltas.find((delta) => delta.aspectId === 'security');

      expect(unchanged?.status).toBe('unchanged');
      expect(unchanged?.delta).toBe(0);
    });

    it('detects regression when overall score drops significantly', () => {
      const previousResult = makeResult({ overallScore: 80 });
      const history: ScoreHistoryFile = { entries: [createHistoryEntry(previousResult)] };
      const currentResult = makeResult({ overallScore: 65 });

      const comparison = compareWithPrevious(currentResult, history, 10);

      expect(comparison?.isRegression).toBe(true);
      expect(comparison?.overallDelta).toBe(-15);
    });

    it('does not flag regression when drop is within threshold', () => {
      const previousResult = makeResult({ overallScore: 80 });
      const history: ScoreHistoryFile = { entries: [createHistoryEntry(previousResult)] };
      const currentResult = makeResult({ overallScore: 75 });

      const comparison = compareWithPrevious(currentResult, history, 10);

      expect(comparison?.isRegression).toBe(false);
      expect(comparison?.overallDelta).toBe(-5);
    });

    it('detects declined aspects', () => {
      const previousResult = makeResult({
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 90,
            summary: '',
            details: '',
            issues: [],
          },
        ],
      });
      const history: ScoreHistoryFile = { entries: [createHistoryEntry(previousResult)] };
      const currentResult = makeResult({
        aspects: [
          {
            aspectId: makeAspectId('security'),
            aspectName: 'Security',
            score: 70,
            summary: '',
            details: '',
            issues: [],
          },
        ],
      });

      const comparison = compareWithPrevious(currentResult, history);
      const declined = comparison?.aspectDeltas.find((delta) => delta.aspectId === 'security');

      expect(declined?.status).toBe('declined');
      expect(declined?.delta).toBe(-20);
    });
  });

  describe('loadHistory and saveHistory', () => {
    let testDirectory: string;

    beforeEach(async () => {
      testDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'score-history-test-'));
    });

    afterEach(async () => {
      await fs.rm(testDirectory, { recursive: true, force: true });
    });

    it('returns empty history when file does not exist', async () => {
      const history = await loadHistory(testDirectory);
      expect(history.entries).toHaveLength(0);
    });

    it('saves and loads history correctly', async () => {
      const entry = createHistoryEntry(makeResult());
      const history: ScoreHistoryFile = { entries: [entry] };

      await saveHistory(testDirectory, history);
      const loaded = await loadHistory(testDirectory);

      expect(loaded.entries).toHaveLength(1);
      expect(loaded.entries[0]?.overallScore).toBe(75);
    });

    it('returns empty history when file contains invalid JSON', async () => {
      const filePath = path.join(testDirectory, '.techaudit-history.json');
      await fs.writeFile(filePath, 'not-json', 'utf8');

      const history = await loadHistory(testDirectory);
      expect(history.entries).toHaveLength(0);
    });

    it('rejects a history whose type-safety record is malformed', async () => {
      await fs.writeFile(
        path.join(testDirectory, '.techaudit-history.json'),
        JSON.stringify({
          entries: [
            {
              timestamp: '2024-06-01T12:00:00',
              overallScore: 70,
              aspects: [],
              typeSafety: { anyUsages: 'many' },
            },
          ],
        }),
      );

      const history = await loadHistory(testDirectory);
      expect(history.entries).toEqual([]);
    });

    it('returns empty history when file has no entries array', async () => {
      const filePath = path.join(testDirectory, '.techaudit-history.json');
      await fs.writeFile(filePath, JSON.stringify({ something: 'else' }), 'utf8');

      const history = await loadHistory(testDirectory);
      expect(history.entries).toHaveLength(0);
    });
  });

  describe('recordAndCompare', () => {
    let testDirectory: string;

    beforeEach(async () => {
      testDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'score-history-record-test-'));
    });

    afterEach(async () => {
      await fs.rm(testDirectory, { recursive: true, force: true });
    });

    it('returns undefined on first run and saves entry', async () => {
      const result = makeResult();
      const comparison = await recordAndCompare(testDirectory, result);

      expect(comparison).toBeUndefined();

      const history = await loadHistory(testDirectory);
      expect(history.entries).toHaveLength(1);
    });

    it('persists type-safety counts and shows their trend after two runs', async () => {
      await recordAndCompare(
        testDirectory,
        makeResult({
          aspects: typeScriptAspects(
            { anyTypes: 4 },
            { anyCasts: 1, forceCasts: 1, regularCasts: 5, nonNullAssertions: 3 },
          ),
        }),
      );
      const stored = await loadHistory(testDirectory);
      expect(stored.entries[0]?.typeSafety).toEqual({
        anyUsages: 5,
        typeAssertions: 6,
        nonNullAssertions: 3,
      });

      const comparison = await recordAndCompare(
        testDirectory,
        makeResult({
          aspects: typeScriptAspects(
            { anyTypes: 2 },
            { anyCasts: 1, forceCasts: 0, regularCasts: 6, nonNullAssertions: 5 },
          ),
        }),
      );

      expect(comparison?.typeSafetyTrend?.map((entry) => [entry.metric, entry.delta])).toEqual([
        ['anyUsages', -2],
        ['typeAssertions', 0],
        ['nonNullAssertions', 2],
      ]);
    });

    it('does not record type-safety counts from a sampled aspect run', async () => {
      const [types, casting] = typeScriptAspects({ anyTypes: 1 }, { nonNullAssertions: 1 });
      if (types === undefined || casting === undefined) throw new Error('missing aspects');
      const result = makeResult({
        aspects: [types, { ...casting, sampling: { analysedFileCount: 10, totalFileCount: 100 } }],
      });

      expect(createHistoryEntry(result).typeSafety).toBeUndefined();
    });

    it('returns comparison on second run', async () => {
      const firstResult = makeResult({ overallScore: 70 });
      await recordAndCompare(testDirectory, firstResult);

      const secondResult = makeResult({ overallScore: 80 });
      const comparison = await recordAndCompare(testDirectory, secondResult);

      expect(comparison).toBeDefined();
      expect(comparison?.overallDelta).toBe(10);
      expect(comparison?.previousOverallScore).toBe(70);
    });
  });
});
