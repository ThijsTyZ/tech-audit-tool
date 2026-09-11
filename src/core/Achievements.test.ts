import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditIssue, type AuditResult, type Severity } from '../types';
import { scoreToGrade, summarizeAchievements } from './Achievements';
import { type ScoreHistoryEntry } from './ScoreHistory';

function makeIssue(severity: Severity): AuditIssue {
  return { severity, message: `${severity} issue` };
}

function makeResult(overrides?: Partial<AuditResult>): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2024-06-01T12:00:00.000Z',
    overallScore: 75,
    aspects: [
      {
        aspectId: 'security' as AspectId,
        aspectName: 'Security',
        score: 75,
        summary: '',
        details: '',
        issues: [],
      },
    ],
    ...overrides,
  };
}

function makeEntry(
  overallScore: number,
  timestamp = '2024-01-01T00:00:00.000Z',
): ScoreHistoryEntry {
  return { timestamp, overallScore, aspects: [] };
}

describe('scoreToGrade', () => {
  it('maps score bands to letter grades', () => {
    expect(scoreToGrade(100)).toBe('A+');
    expect(scoreToGrade(97)).toBe('A+');
    expect(scoreToGrade(90)).toBe('A');
    expect(scoreToGrade(85)).toBe('B');
    expect(scoreToGrade(72)).toBe('C');
    expect(scoreToGrade(61)).toBe('D');
    expect(scoreToGrade(40)).toBe('F');
  });
});

describe('summarizeAchievements', () => {
  it('treats an audit with no prior history as the first audit', () => {
    const summary = summarizeAchievements(makeResult({ overallScore: 55 }), []);

    expect(summary.totalAudits).toBe(1);
    expect(summary.improvementStreak).toBe(0);
    expect(summary.previousScore).toBeUndefined();
    expect(summary.scoreDelta).toBeUndefined();
    expect(summary.bestScore).toBe(55);
    expect(summary.isPersonalBest).toBe(false);
    expect(summary.achievements.map((achievement) => achievement.id)).toContain('first-audit');
  });

  it('counts consecutive strictly-improving audits as the streak', () => {
    const summary = summarizeAchievements(makeResult({ overallScore: 80 }), [
      makeEntry(50),
      makeEntry(60),
      makeEntry(70),
    ]);

    expect(summary.improvementStreak).toBe(3);
    expect(summary.scoreDelta).toBe(10);
    expect(summary.achievements.map((achievement) => achievement.id)).toContain('hot-streak');
  });

  it('breaks the streak at the first non-improvement', () => {
    const summary = summarizeAchievements(makeResult({ overallScore: 80 }), [
      makeEntry(55),
      makeEntry(90),
      makeEntry(70),
    ]);

    expect(summary.improvementStreak).toBe(1);
  });

  it('does not count an unchanged score as an improvement', () => {
    const summary = summarizeAchievements(makeResult({ overallScore: 70 }), [makeEntry(70)]);

    expect(summary.improvementStreak).toBe(0);
    expect(summary.achievements.map((achievement) => achievement.id)).not.toContain('improving');
  });

  it('awards a personal best only when the score beats every prior audit', () => {
    const beatsAll = summarizeAchievements(makeResult({ overallScore: 88 }), [
      makeEntry(70),
      makeEntry(85),
    ]);
    expect(beatsAll.isPersonalBest).toBe(true);
    expect(beatsAll.bestScore).toBe(88);
    expect(beatsAll.achievements.map((achievement) => achievement.id)).toContain('personal-best');

    const tiesBest = summarizeAchievements(makeResult({ overallScore: 85 }), [
      makeEntry(70),
      makeEntry(85),
    ]);
    expect(tiesBest.isPersonalBest).toBe(false);
    expect(tiesBest.bestScore).toBe(85);
  });

  it('unlocks Unstoppable at five improvements and Flawless at a perfect score', () => {
    const summary = summarizeAchievements(makeResult({ overallScore: 100 }), [
      makeEntry(40),
      makeEntry(50),
      makeEntry(60),
      makeEntry(70),
      makeEntry(80),
    ]);

    const ids = summary.achievements.map((achievement) => achievement.id);
    expect(ids).toContain('unstoppable');
    expect(ids).toContain('flawless');
    expect(ids).not.toContain('hot-streak');
  });

  it('unlocks All Clear only when there are no critical or high issues', () => {
    const clean = summarizeAchievements(makeResult({ overallScore: 65 }), [makeEntry(60)]);
    expect(clean.achievements.map((achievement) => achievement.id)).toContain('all-clear');

    const withHighIssue = summarizeAchievements(
      makeResult({
        overallScore: 65,
        aspects: [
          {
            aspectId: 'security' as AspectId,
            aspectName: 'Security',
            score: 40,
            summary: '',
            details: '',
            issues: [makeIssue('high')],
          },
        ],
      }),
      [makeEntry(60)],
    );
    expect(withHighIssue.achievements.map((achievement) => achievement.id)).not.toContain(
      'all-clear',
    );
  });

  it('unlocks Comeback when recovering from a sub-70 score to 80 or above', () => {
    const summary = summarizeAchievements(makeResult({ overallScore: 82 }), [makeEntry(58)]);
    expect(summary.achievements.map((achievement) => achievement.id)).toContain('comeback');
  });
});
