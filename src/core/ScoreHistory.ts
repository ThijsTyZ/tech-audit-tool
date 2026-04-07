import fs from 'node:fs/promises';
import path from 'node:path';

import { type AspectId, type AuditResult } from '../types';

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
}

export function getHistoryFilePath(projectRoot: string): string {
  return path.join(projectRoot, historyFileName);
}

export async function loadHistory(projectRoot: string): Promise<ScoreHistoryFile> {
  const filePath = getHistoryFilePath(projectRoot);
  try {
    const content = await fs.readFile(filePath);
    const parsed = JSON.parse(content.toString()) as ScoreHistoryFile;
    if (!Array.isArray(parsed.entries)) {
      return { entries: [] };
    }
    return parsed;
  } catch {
    return { entries: [] };
  }
}

export async function saveHistory(projectRoot: string, history: ScoreHistoryFile): Promise<void> {
  const filePath = getHistoryFilePath(projectRoot);
  await fs.writeFile(filePath, JSON.stringify(history, undefined, 2), 'utf8');
}

export function createHistoryEntry(result: AuditResult): ScoreHistoryEntry {
  return {
    timestamp: result.timestamp,
    overallScore: result.overallScore,
    aspects: result.aspects.map((aspect) => ({
      aspectId: aspect.aspectId,
      aspectName: aspect.aspectName,
      score: aspect.score,
    })),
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

  const currentAspectIds = new Set(result.aspects.map((aspect) => aspect.aspectId as string));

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

  return {
    overallDelta,
    previousOverallScore: previous.overallScore,
    aspectDeltas,
    isRegression,
    regressionThreshold,
  };
}

export async function recordAndCompare(
  projectRoot: string,
  result: AuditResult,
  regressionThreshold?: number,
): Promise<ScoreComparison | undefined> {
  const history = await loadHistory(projectRoot);
  const comparison = compareWithPrevious(result, history, regressionThreshold);
  const entry = createHistoryEntry(result);
  const updatedHistory = appendEntry(history, entry);
  await saveHistory(projectRoot, updatedHistory);
  return comparison;
}
