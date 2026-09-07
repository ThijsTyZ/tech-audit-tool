import { describe, expect, it } from 'vitest';

import { type AspectId, type AspectResult, type AuditCategory, type Severity } from '../types';
import { defaultHourlyRate, estimateTechDebt, formatCost } from './TechDebt';

function aspect(
  aspectId: string,
  severities: ReadonlyArray<Severity>,
  extra: ReadonlyArray<{ readonly severity: Severity; readonly isExecutionFailure?: boolean }> = [],
): AspectResult {
  return {
    aspectId: aspectId as AspectId,
    aspectName: aspectId,
    score: 50,
    summary: '',
    details: '',
    issues: [
      ...severities.map((severity) => ({ severity, message: `${severity} issue` })),
      ...extra.map((entry) => ({
        severity: entry.severity,
        message: 'extra',
        ...(entry.isExecutionFailure === undefined
          ? {}
          : { isExecutionFailure: entry.isExecutionFailure }),
      })),
    ],
  };
}

const categories = new Map<AspectId, AuditCategory>([
  ['security' as AspectId, 'security'],
  ['quality' as AspectId, 'quality'],
]);

describe('estimateTechDebt', () => {
  it('sums default per-severity hours and values them at the default rate', () => {
    const estimate = estimateTechDebt(
      [aspect('security', ['critical', 'high']), aspect('quality', ['medium', 'low', 'info'])],
      categories,
    );

    // 8 + 4 + 2 + 0.5 + 0 (info contributes nothing)
    expect(estimate.totalHours).toBe(14.5);
    expect(estimate.issueCount).toBe(4);
    expect(estimate.hourlyRate).toBe(defaultHourlyRate);
    expect(estimate.totalCost).toBe(Math.round(14.5 * defaultHourlyRate));
    expect(estimate.currency).toBe('EUR');
  });

  it('breaks hours down by severity and by category', () => {
    const estimate = estimateTechDebt(
      [aspect('security', ['critical', 'critical']), aspect('quality', ['high'])],
      categories,
    );

    expect(estimate.hoursBySeverity).toEqual({ critical: 16, high: 4 });
    expect(estimate.hoursByCategory).toEqual({ security: 16, quality: 4 });
  });

  it('ignores issues that only report an aspect execution failure', () => {
    const estimate = estimateTechDebt(
      [aspect('security', [], [{ severity: 'critical', isExecutionFailure: true }])],
      categories,
    );

    expect(estimate.totalHours).toBe(0);
    expect(estimate.issueCount).toBe(0);
  });

  it('applies config overrides for rate, currency and severity weights', () => {
    const estimate = estimateTechDebt([aspect('security', ['high', 'high'])], categories, {
      hourlyRate: 100,
      currency: 'USD',
      hoursBySeverity: { high: 3 },
    });

    expect(estimate.totalHours).toBe(6);
    expect(estimate.totalCost).toBe(600);
    expect(estimate.currency).toBe('USD');
  });

  it('derives cost from the unrounded hours so fractional weights are not distorted', () => {
    const estimate = estimateTechDebt([aspect('quality', ['low'])], categories, {
      hoursBySeverity: { low: 0.25 },
    });

    expect(estimate.totalHours).toBe(0.25);
    // round(0.25 * 85) = 21, not round(0.3 * 85) = 26
    expect(estimate.totalCost).toBe(21);
  });

  it('counts a configured non-zero info weight', () => {
    const estimate = estimateTechDebt([aspect('quality', ['info', 'info'])], categories, {
      hoursBySeverity: { info: 1.5 },
    });

    expect(estimate.hoursBySeverity).toEqual({ info: 3 });
    expect(estimate.totalHours).toBe(3);
    expect(estimate.issueCount).toBe(2);
  });

  it('returns a zero estimate for a clean codebase', () => {
    const estimate = estimateTechDebt([aspect('security', [])], categories);
    expect(estimate.totalHours).toBe(0);
    expect(estimate.totalCost).toBe(0);
    expect(estimate.hoursBySeverity).toEqual({});
  });
});

describe('formatCost', () => {
  it('groups thousands and prefixes the currency', () => {
    expect(formatCost(2083, 'EUR')).toBe('EUR 2,083');
    expect(formatCost(1_234_567, 'USD')).toBe('USD 1,234,567');
    expect(formatCost(85, 'EUR')).toBe('EUR 85');
    expect(formatCost(0, 'EUR')).toBe('EUR 0');
  });
});
