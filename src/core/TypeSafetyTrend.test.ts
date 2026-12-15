import { describe, expect, it } from 'vitest';

import {
  collectTypeSafetyCounts,
  compareTypeSafety,
  deltasToCounts,
  describeTypeSafetyCounts,
  isTypeSafetyCounts,
  isTypeSafetyRegression,
} from './TypeSafetyTrend';
import { type AspectId, type AspectResult, type AuditResult } from '../types';

function aspect(aspectId: string, metrics?: Readonly<Record<string, number>>): AspectResult {
  return {
    aspectId: aspectId as AspectId,
    aspectName: aspectId,
    score: 100,
    summary: '',
    details: '',
    issues: [],
    ...(metrics === undefined ? {} : { metrics }),
  };
}

function result(aspects: ReadonlyArray<AspectResult>): AuditResult {
  return { projectName: 'app', timestamp: '2026-12-11T10:00:00', overallScore: 90, aspects };
}

describe('collectTypeSafetyCounts', () => {
  it('combines the typescript-types and typescript-casting metrics', () => {
    expect(
      collectTypeSafetyCounts(
        result([
          aspect('typescript-types', { anyTypes: 3, objectTypes: 9 }),
          aspect('typescript-casting', {
            anyCasts: 2,
            forceCasts: 1,
            regularCasts: 4,
            nonNullAssertions: 6,
          }),
        ]),
      ),
    ).toEqual({ anyUsages: 5, typeAssertions: 5, nonNullAssertions: 6 });
  });

  it('is undefined unless both aspects ran with metrics', () => {
    expect(collectTypeSafetyCounts(result([aspect('typescript-types', {})]))).toBeUndefined();
    expect(
      collectTypeSafetyCounts(
        result([aspect('typescript-types', {}), aspect('typescript-casting')]),
      ),
    ).toBeUndefined();
  });
});

describe('compareTypeSafety', () => {
  it('reports per-metric deltas and flags an increase as a regression', () => {
    const deltas = compareTypeSafety(
      { anyUsages: 4, typeAssertions: 2, nonNullAssertions: 1 },
      { anyUsages: 5, typeAssertions: 2, nonNullAssertions: 0 },
    );
    const counts = deltasToCounts(deltas);

    expect(counts).toEqual({ anyUsages: -1, typeAssertions: 0, nonNullAssertions: 1 });
    expect(isTypeSafetyRegression(counts)).toBe(true);
    expect(describeTypeSafetyCounts(counts)).toBe(
      '`any` usages -1, Type assertions 0, Non-null assertions +1',
    );
    expect(isTypeSafetyRegression({ anyUsages: -1, typeAssertions: 0, nonNullAssertions: 0 })).toBe(
      false,
    );
  });
});

describe('isTypeSafetyCounts', () => {
  it('accepts complete numeric records only', () => {
    expect(isTypeSafetyCounts({ anyUsages: 1, typeAssertions: 0, nonNullAssertions: 2 })).toBe(
      true,
    );
    expect(isTypeSafetyCounts({ anyUsages: 1 })).toBe(false);
    expect(isTypeSafetyCounts(undefined)).toBe(false);
  });
});
