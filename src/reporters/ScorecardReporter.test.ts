import { describe, expect, it } from 'vitest';

import { type AchievementSummary } from '../core/Achievements';
import { type AspectId, type AuditResult } from '../types';
import { scorecardReporter } from './ScorecardReporter';

function makeResult(overrides?: Partial<AuditResult>): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2024-06-01T12:00:00.000Z',
    overallScore: 82,
    aspects: [
      {
        aspectId: 'security' as AspectId,
        aspectName: 'Security',
        score: 82,
        summary: '',
        details: '',
        issues: [],
      },
    ],
    ...overrides,
  };
}

function makeSummary(overrides?: Partial<AchievementSummary>): AchievementSummary {
  return {
    currentScore: 82,
    grade: 'B',
    improvementStreak: 2,
    previousScore: 74,
    scoreDelta: 8,
    bestScore: 82,
    isPersonalBest: true,
    totalAudits: 4,
    achievements: [
      { id: 'personal-best', label: 'Personal Best', description: '', icon: '🏆' },
      { id: 'improving', label: 'On the Rise', description: '', icon: '📈' },
    ],
    ...overrides,
  };
}

describe('scorecardReporter.generateScorecard', () => {
  it('produces a well-formed SVG with the score, grade and streak', () => {
    const svg = scorecardReporter.generateScorecard(makeResult(), makeSummary());

    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('</svg>');
    expect(svg).toContain('>82<');
    expect(svg).toContain('>B<');
    expect(svg).toContain('2-audit improvement streak');
    expect(svg).toContain('▲ +8 since last audit');
  });

  it('renders achievement labels as chips', () => {
    const svg = scorecardReporter.generateScorecard(makeResult(), makeSummary());

    expect(svg).toContain('🏆 Personal Best');
    expect(svg).toContain('📈 On the Rise');
  });

  it('shows a first-audit message when there is no previous score', () => {
    const firstAuditSummary: AchievementSummary = {
      currentScore: 55,
      grade: 'F',
      improvementStreak: 0,
      bestScore: 55,
      isPersonalBest: false,
      totalAudits: 1,
      achievements: [],
    };
    const svg = scorecardReporter.generateScorecard(
      makeResult({ overallScore: 55 }),
      firstAuditSummary,
    );

    expect(svg).toContain('First recorded audit');
    expect(svg).toContain('No active improvement streak');
  });

  it('wraps achievement chips onto a new row instead of overflowing the card width', () => {
    const svg = scorecardReporter.generateScorecard(
      makeResult(),
      makeSummary({
        achievements: [
          { id: 'flawless', label: 'Flawless', description: '', icon: '💎' },
          { id: 'personal-best', label: 'Personal Best', description: '', icon: '🏆' },
          { id: 'unstoppable', label: 'Unstoppable', description: '', icon: '🚀' },
          { id: 'comeback', label: 'Comeback', description: '', icon: '💪' },
        ],
      }),
    );

    const chipMatches = [
      ...svg.matchAll(/<g transform="translate\((\d+), (\d+)\)"><rect width="(\d+)"/g),
    ];
    expect(chipMatches).toHaveLength(4);
    for (const [, x, , width] of chipMatches) {
      expect(Number(x) + Number(width)).toBeLessThanOrEqual(520 - 32 - 32);
    }
    const svgOpenTag = svg.slice(0, svg.indexOf('>') + 1);
    expect(svgOpenTag).toContain('height="360"');
  });

  it('falls back to a prompt when no achievements are unlocked', () => {
    const svg = scorecardReporter.generateScorecard(
      makeResult(),
      makeSummary({ achievements: [] }),
    );

    expect(svg).toContain('No achievements unlocked yet');
  });

  it('escapes XML-significant characters in the project name', () => {
    const svg = scorecardReporter.generateScorecard(
      makeResult({ projectName: 'acme <team> & "co"' }),
      makeSummary(),
    );

    expect(svg).toContain('acme &lt;team&gt; &amp; &quot;co&quot;');
    expect(svg).not.toContain('<team>');
  });

  it('marks the card as a PR review when in pull request mode', () => {
    const svg = scorecardReporter.generateScorecard(
      makeResult({ isPullRequestMode: true }),
      makeSummary(),
    );

    expect(svg).toContain('PR review');
  });
});
