import fs from 'node:fs/promises';
import path from 'node:path';

import { type AspectId, type AuditResult, type TypeSafetyCounts } from '../types';
import {
  collectTypeSafetyCounts,
  compareTypeSafety,
  isTypeSafetyCounts,
  type TypeSafetyDelta,
} from './TypeSafetyTrend';

const historyFileName = '.techaudit-history.json';
const defaultRegressionThreshold = 10;

export interface ScoreHistoryEntry {
  readonly timestamp: string;
  readonly overallScore: number;
  readonly aspects: ReadonlyArray<{
    readonly aspectId: string;
    readonly aspectName: string;
    readonly score: number;
  }>;
  /** Estimated remediation hours at this point in time (see `TechDebtEstimate`). */
  readonly techDebtHours?: number;
  /** `any`, type-assertion and non-null-assertion counts, when both TypeScript aspects ran. */
  readonly typeSafety?: TypeSafetyCounts;
}

export interface ScoreHistoryFile {
  readonly entries: ReadonlyArray<ScoreHistoryEntry>;
}

export interface AspectDelta {
  readonly aspectId: AspectId;
  readonly aspectName: string;
  readonly currentScore: number;
  readonly previousScore?: number;
  readonly delta?: number;
  readonly status: 'improved' | 'declined' | 'unchanged' | 'new' | 'removed';
}

export interface ScoreComparison {
  readonly overallDelta?: number;
  readonly previousOverallScore?: number;
  readonly aspectDeltas: ReadonlyArray<AspectDelta>;
  readonly isRegression: boolean;
  readonly regressionThreshold: number;
  /** Estimated remediation hours recorded on the previous audit, when present. */
  readonly previousTechDebtHours?: number;
  /** Current minus previous remediation hours; negative means debt was paid down. */
  readonly techDebtHoursDelta?: number;
  /** Type-safety counts versus the previous audit, when both audits recorded them. */
  readonly typeSafetyTrend?: ReadonlyArray<TypeSafetyDelta>;
}

export function getHistoryFilePath(historyDirectory: string): string {
  return path.join(historyDirectory, historyFileName);
}

function isErrorWithCode(
  error: unknown,
): error is NodeJS.ErrnoException & { readonly code: string } {
  return error instanceof Error && 'code' in error && typeof error.code === 'string';
}

function isScoreHistoryEntry(value: unknown): value is ScoreHistoryEntry {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const scoreHistoryEntry = value as Record<string, unknown>;
  if (
    typeof scoreHistoryEntry['timestamp'] !== 'string' ||
    typeof scoreHistoryEntry['overallScore'] !== 'number' ||
    !Array.isArray(scoreHistoryEntry['aspects'])
  ) {
    return false;
  }

  if (
    scoreHistoryEntry['techDebtHours'] !== undefined &&
    typeof scoreHistoryEntry['techDebtHours'] !== 'number'
  ) {
    return false;
  }

  if (
    scoreHistoryEntry['typeSafety'] !== undefined &&
    !isTypeSafetyCounts(scoreHistoryEntry['typeSafety'])
  ) {
    return false;
  }

  return scoreHistoryEntry['aspects'].every((aspect) => {
    if (typeof aspect !== 'object' || aspect === null) {
      return false;
    }

    const aspectRecord = aspect as Record<string, unknown>;
    return (
      typeof aspectRecord['aspectId'] === 'string' &&
      typeof aspectRecord['aspectName'] === 'string' &&
      typeof aspectRecord['score'] === 'number'
    );
  });
}

function isScoreHistoryFile(value: unknown): value is ScoreHistoryFile {
  if (typeof value !== 'object' || value === null) {
    return false;
  }

  const scoreHistoryFile = value as Record<string, unknown>;
  return (
    Array.isArray(scoreHistoryFile['entries']) &&
    scoreHistoryFile['entries'].every((entry) => isScoreHistoryEntry(entry))
  );
}

export async function loadHistory(historyDirectory: string): Promise<ScoreHistoryFile> {
  const filePath = getHistoryFilePath(historyDirectory);

  let content: Buffer;
  try {
    content = await fs.readFile(filePath);
  } catch (error: unknown) {
    if (isErrorWithCode(error) && error.code === 'ENOENT') {
      return { entries: [] };
    }

    throw error;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(content.toString());
  } catch (error: unknown) {
    if (error instanceof SyntaxError) {
      return { entries: [] };
    }

    throw error;
  }

  if (!isScoreHistoryFile(parsed)) {
    return { entries: [] };
  }

  return parsed;
}

export async function saveHistory(
  historyDirectory: string,
  history: ScoreHistoryFile,
): Promise<void> {
  const filePath = getHistoryFilePath(historyDirectory);
  const directoryPath = path.dirname(filePath);

  await fs.mkdir(directoryPath, { recursive: true });
  const temporaryFilePath = path.join(
    directoryPath,
    `${path.basename(filePath)}.${process.pid}.${Date.now()}.tmp`,
  );
  const serializedHistory = JSON.stringify(history, undefined, 2);
  let hasRenamedTemporaryFile = false;

  try {
    await fs.writeFile(temporaryFilePath, serializedHistory, 'utf8');
    await fs.rename(temporaryFilePath, filePath);
    hasRenamedTemporaryFile = true;
  } finally {
    if (!hasRenamedTemporaryFile) {
      await fs.rm(temporaryFilePath, { force: true });
    }
  }
}

export function createHistoryEntry(result: AuditResult): ScoreHistoryEntry {
  const typeSafety = collectTypeSafetyCounts(result);
  return {
    timestamp: result.timestamp,
    overallScore: result.overallScore,
    aspects: result.aspects.map((aspect) => ({
      aspectId: aspect.aspectId,
      aspectName: aspect.aspectName,
      score: aspect.score,
    })),
    ...(result.techDebt === undefined ? {} : { techDebtHours: result.techDebt.totalHours }),
    ...(typeSafety === undefined ? {} : { typeSafety }),
  };
}

export function appendEntry(history: ScoreHistoryFile, entry: ScoreHistoryEntry): ScoreHistoryFile {
  return { entries: [...history.entries, entry] };
}

export function compareWithPrevious(
  result: AuditResult,
  history: ScoreHistoryFile,
  regressionThreshold: number = defaultRegressionThreshold,
): ScoreComparison | undefined {
  if (history.entries.length === 0) {
    return undefined;
  }

  const previous = history.entries.at(-1);
  if (previous === undefined) {
    return undefined;
  }

  const overallDelta = result.overallScore - previous.overallScore;

  const previousAspectMap = new Map<
    string,
    { readonly aspectName: string; readonly score: number }
  >(previous.aspects.map((aspect) => [aspect.aspectId, aspect]));

  const currentAspectIds = new Set<string>(result.aspects.map((aspect) => aspect.aspectId));

  const aspectDeltas: Array<AspectDelta> = [];

  // Current aspects: compare with previous or mark as new
  for (const aspect of result.aspects) {
    const previousAspect = previousAspectMap.get(aspect.aspectId);
    if (previousAspect === undefined) {
      aspectDeltas.push({
        aspectId: aspect.aspectId,
        aspectName: aspect.aspectName,
        currentScore: aspect.score,
        status: 'new',
      });
    } else {
      const delta = aspect.score - previousAspect.score;
      let status: AspectDelta['status'];
      if (delta > 0) {
        status = 'improved';
      } else if (delta < 0) {
        status = 'declined';
      } else {
        status = 'unchanged';
      }
      aspectDeltas.push({
        aspectId: aspect.aspectId,
        aspectName: aspect.aspectName,
        currentScore: aspect.score,
        previousScore: previousAspect.score,
        delta,
        status,
      });
    }
  }

  // Removed aspects: in previous but not in current
  for (const previousAspect of previous.aspects) {
    if (!currentAspectIds.has(previousAspect.aspectId)) {
      aspectDeltas.push({
        aspectId: previousAspect.aspectId as AspectId,
        aspectName: previousAspect.aspectName,
        currentScore: 0,
        previousScore: previousAspect.score,
        status: 'removed',
      });
    }
  }

  const isRegression = overallDelta <= -regressionThreshold;

  const techDebtTrend: {
    previousTechDebtHours?: number;
    techDebtHoursDelta?: number;
  } = {};
  if (previous.techDebtHours !== undefined && result.techDebt !== undefined) {
    techDebtTrend.previousTechDebtHours = previous.techDebtHours;
    techDebtTrend.techDebtHoursDelta =
      Math.round((result.techDebt.totalHours - previous.techDebtHours) * 10) / 10;
  }

  const currentTypeSafety = collectTypeSafetyCounts(result);
  const typeSafetyTrend =
    currentTypeSafety === undefined || previous.typeSafety === undefined
      ? undefined
      : compareTypeSafety(currentTypeSafety, previous.typeSafety);

  return {
    overallDelta,
    previousOverallScore: previous.overallScore,
    aspectDeltas,
    isRegression,
    regressionThreshold,
    ...techDebtTrend,
    ...(typeSafetyTrend === undefined ? {} : { typeSafetyTrend }),
  };
}

export async function recordAndCompare(
  historyDirectory: string,
  result: AuditResult,
  regressionThreshold?: number,
): Promise<ScoreComparison | undefined> {
  const history = await loadHistory(historyDirectory);
  const comparison = compareWithPrevious(result, history, regressionThreshold);
  const entry = createHistoryEntry(result);
  const updatedHistory = appendEntry(history, entry);
  await saveHistory(historyDirectory, updatedHistory);
  return comparison;
}
