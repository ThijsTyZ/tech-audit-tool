import { type AuditResult } from '../types';
import { type ScoreHistoryEntry } from './ScoreHistory';

/** A single unlocked badge shown on the shareable scorecard. */
export interface Achievement {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  /** Emoji rendered next to the label on the scorecard and in the console. */
  readonly icon: string;
}

/**
 * Gamification view over `ScoreHistory`: the current grade, the active
 * score-improvement streak, personal-best tracking, and the list of unlocked
 * achievements. Consumed by `scorecardReporter` to render a shareable image and
 * logged to the console after an audit.
 */
export interface AchievementSummary {
  readonly currentScore: number;
  readonly grade: string;
  /**
   * Number of consecutive prior audits, walking back from the most recent, whose
   * overall score strictly improved on the one before it (anchored on the
   * current audit). `0` means the current score did not beat the previous audit.
   */
  readonly improvementStreak: number;
  readonly previousScore?: number;
  readonly scoreDelta?: number;
  /** Highest overall score ever recorded, including the current audit. */
  readonly bestScore: number;
  /** `true` when the current audit set a new all-time high (needs prior history). */
  readonly isPersonalBest: boolean;
  /** Total audits represented, including the current one. */
  readonly totalAudits: number;
  readonly achievements: ReadonlyArray<Achievement>;
}

const gradeThresholds: ReadonlyArray<{ readonly minimum: number; readonly grade: string }> = [
  { minimum: 97, grade: 'A+' },
  { minimum: 90, grade: 'A' },
  { minimum: 80, grade: 'B' },
  { minimum: 70, grade: 'C' },
  { minimum: 60, grade: 'D' },
  { minimum: 0, grade: 'F' },
];

export function scoreToGrade(score: number): string {
  return gradeThresholds.find((threshold) => score >= threshold.minimum)?.grade ?? 'F';
}

function countBlockingIssues(result: AuditResult): number {
  return result.aspects.reduce(
    (total, aspect) =>
      total +
      aspect.issues.filter((issue) => issue.severity === 'critical' || issue.severity === 'high')
        .length,
    0,
  );
}

function computeImprovementStreak(
  currentScore: number,
  previousEntries: ReadonlyArray<ScoreHistoryEntry>,
): number {
  let streak = 0;
  let laterScore = currentScore;
  for (let index = previousEntries.length - 1; index >= 0; index -= 1) {
    const entry = previousEntries[index];
    if (entry === undefined || laterScore <= entry.overallScore) {
      break;
    }
    streak += 1;
    laterScore = entry.overallScore;
  }
  return streak;
}

function collectAchievements(
  result: AuditResult,
  options: {
    readonly improvementStreak: number;
    readonly isPersonalBest: boolean;
    readonly totalAudits: number;
    readonly previousScore?: number;
  },
): ReadonlyArray<Achievement> {
  const { improvementStreak, isPersonalBest, totalAudits, previousScore } = options;
  const currentScore = result.overallScore;
  const achievements: Array<Achievement> = [];

  if (currentScore === 100) {
    achievements.push({
      id: 'flawless',
      label: 'Flawless',
      description: 'Perfect overall score of 100.',
      icon: '💎',
    });
  } else if (currentScore >= 90) {
    achievements.push({
      id: 'high-performer',
      label: 'High Performer',
      description: 'Overall score of 90 or above.',
      icon: '⭐',
    });
  }

  if (isPersonalBest) {
    achievements.push({
      id: 'personal-best',
      label: 'Personal Best',
      description: 'New all-time high overall score.',
      icon: '🏆',
    });
  }

  if (improvementStreak >= 5) {
    achievements.push({
      id: 'unstoppable',
      label: 'Unstoppable',
      description: 'Five or more consecutive audits with an improving score.',
      icon: '🚀',
    });
  } else if (improvementStreak >= 3) {
    achievements.push({
      id: 'hot-streak',
      label: 'Hot Streak',
      description: 'Three or more consecutive audits with an improving score.',
      icon: '🔥',
    });
  } else if (improvementStreak >= 1) {
    achievements.push({
      id: 'improving',
      label: 'On the Rise',
      description: 'Score improved since the previous audit.',
      icon: '📈',
    });
  }

  if (previousScore !== undefined && previousScore < 70 && currentScore >= 80) {
    achievements.push({
      id: 'comeback',
      label: 'Comeback',
      description: 'Recovered from a sub-70 score to 80 or above.',
      icon: '💪',
    });
  }

  if (countBlockingIssues(result) === 0) {
    achievements.push({
      id: 'all-clear',
      label: 'All Clear',
      description: 'No critical or high-severity issues.',
      icon: '✅',
    });
  }

  if (totalAudits === 1) {
    achievements.push({
      id: 'first-audit',
      label: 'First Audit',
      description: 'First recorded audit for this project.',
      icon: '🌱',
    });
  }

  return achievements;
}

/**
 * Builds the gamification summary for an audit. `previousEntries` are the score
 * history entries recorded *before* this audit, oldest first; pass an empty
 * array for a project's first audit.
 */
export function summarizeAchievements(
  result: AuditResult,
  previousEntries: ReadonlyArray<ScoreHistoryEntry>,
): AchievementSummary {
  const currentScore = result.overallScore;
  const previousEntry = previousEntries.at(-1);
  const previousScore = previousEntry?.overallScore;

  const improvementStreak = computeImprovementStreak(currentScore, previousEntries);

  const previousScores = previousEntries.map((entry) => entry.overallScore);
  const bestPreviousScore = previousScores.length > 0 ? Math.max(...previousScores) : undefined;
  const bestScore =
    bestPreviousScore === undefined ? currentScore : Math.max(currentScore, bestPreviousScore);
  const isPersonalBest = bestPreviousScore !== undefined && currentScore > bestPreviousScore;
  const totalAudits = previousEntries.length + 1;

  const achievements = collectAchievements(result, {
    improvementStreak,
    isPersonalBest,
    totalAudits,
    ...(previousScore === undefined ? {} : { previousScore }),
  });

  return {
    currentScore,
    grade: scoreToGrade(currentScore),
    improvementStreak,
    bestScore,
    isPersonalBest,
    totalAudits,
    achievements,
    ...(previousScore === undefined
      ? {}
      : { previousScore, scoreDelta: currentScore - previousScore }),
  };
}
