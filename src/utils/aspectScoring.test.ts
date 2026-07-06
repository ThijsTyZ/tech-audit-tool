import { describe, it, expect } from 'vitest';

import { calculateDensityScore } from './aspectScoring';
import { type AuditIssue } from '../types';

const mediumIssue: AuditIssue = { severity: 'medium', message: 'medium issue' };
const lowIssue: AuditIssue = { severity: 'low', message: 'low issue' };

describe('calculateDensityScore', () => {
  it('should return 100 when there are no issues', () => {
    expect(calculateDensityScore([], 25)).toBe(100);
  });

  it('should deduct 5 per medium and 2 per other severity in small projects', () => {
    expect(calculateDensityScore([mediumIssue, lowIssue], 5)).toBe(93);
  });

  it('should scale deductions down relative to file count in large projects', () => {
    expect(calculateDensityScore([mediumIssue], 100)).toBe(100);
    expect(
      calculateDensityScore(
        Array.from({ length: 20 }, () => mediumIssue),
        100,
      ),
    ).toBe(90);
  });

  it('should not go below zero', () => {
    expect(
      calculateDensityScore(
        Array.from({ length: 100 }, () => mediumIssue),
        1,
      ),
    ).toBe(0);
  });
});
