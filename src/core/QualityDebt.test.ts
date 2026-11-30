import { describe, it, expect } from 'vitest';

import { computeQualityDebt } from './QualityDebt';
import {
  type AspectId,
  type AspectResult,
  type AuditCategory,
  type AuditIssue,
  type Confidence,
  type Severity,
} from '../types';

function makeIssue(severity: Severity, confidence?: Confidence): AuditIssue {
  return { severity, message: 'test', ...(confidence === undefined ? {} : { confidence }) };
}

function makeAspect(id: string, issues: ReadonlyArray<AuditIssue>): AspectResult {
  return {
    aspectId: id as AspectId,
    aspectName: id,
    score: 80,
    summary: '',
    details: '',
    issues,
  };
}

function makeCategories(
  entries: ReadonlyArray<[string, AuditCategory]>,
): ReadonlyMap<AspectId, AuditCategory> {
  return new Map(entries.map(([id, cat]) => [id as AspectId, cat]));
}

describe('computeQualityDebt', () => {
  it('adds no debt for a finding a second model disputed', () => {
    const disputed: AuditIssue = {
      ...makeIssue('critical', 'low'),
      consensus: { status: 'disputed', verifier: 'openai:gpt-5:medium' },
    };
    const unverified: AuditIssue = {
      ...makeIssue('critical', 'high'),
      consensus: { status: 'unverified', verifier: 'openai:gpt-5:medium' },
    };

    const debt = computeQualityDebt(
      [makeAspect('documentation', [disputed, unverified])],
      makeCategories([['documentation', 'quality']]),
    );

    expect(debt.overall).toBe(8);
  });

  it('should return zero debt for empty results', () => {
    const debt = computeQualityDebt([], new Map());
    expect(debt.overall).toBe(0);
    expect(debt.byCategory).toEqual({});
  });

  it('should weigh critical issues heavier than low-severity ones', () => {
    const critical = computeQualityDebt(
      [makeAspect('a', [makeIssue('critical', 'high')])],
      makeCategories([['a', 'security']]),
    );
    const low = computeQualityDebt(
      [makeAspect('a', [makeIssue('low', 'high')])],
      makeCategories([['a', 'security']]),
    );

    expect(critical.overall).toBeGreaterThan(low.overall);
  });

  it('should weigh low-confidence issues less than high-confidence issues of the same severity', () => {
    const highConfidence = computeQualityDebt(
      [makeAspect('a', [makeIssue('high', 'high')])],
      new Map(),
    );
    const lowConfidence = computeQualityDebt(
      [makeAspect('a', [makeIssue('high', 'low')])],
      new Map(),
    );

    expect(lowConfidence.overall).toBeLessThan(highConfidence.overall);
    expect(lowConfidence.overall).toBeGreaterThan(0);
  });

  it('should treat issues without an explicit confidence as medium', () => {
    const withoutConfidence = computeQualityDebt([makeAspect('a', [makeIssue('high')])], new Map());
    const withMedium = computeQualityDebt(
      [makeAspect('a', [makeIssue('high', 'medium')])],
      new Map(),
    );

    expect(withoutConfidence.overall).toBe(withMedium.overall);
  });

  it('should contribute zero debt for info-severity issues', () => {
    const debt = computeQualityDebt([makeAspect('a', [makeIssue('info', 'high')])], new Map());
    expect(debt.overall).toBe(0);
  });

  it('should bucket debt by category', () => {
    const debt = computeQualityDebt(
      [
        makeAspect('sec-aspect', [makeIssue('critical', 'high')]),
        makeAspect('qual-aspect', [makeIssue('medium', 'high')]),
      ],
      makeCategories([
        ['sec-aspect', 'security'],
        ['qual-aspect', 'quality'],
      ]),
    );

    expect(debt.byCategory.security).toBeGreaterThan(0);
    expect(debt.byCategory.quality).toBeGreaterThan(0);
    expect(debt.byCategory.security).toBeGreaterThan(debt.byCategory.quality ?? 0);
  });

  it('should omit categories with no debt', () => {
    const debt = computeQualityDebt(
      [makeAspect('sec-aspect', [makeIssue('critical', 'high')])],
      makeCategories([['sec-aspect', 'security']]),
    );

    expect(debt.byCategory.quality).toBeUndefined();
  });

  it('should sum debt across multiple issues and aspects', () => {
    const debt = computeQualityDebt(
      [
        makeAspect('a', [makeIssue('high', 'high'), makeIssue('medium', 'high')]),
        makeAspect('b', [makeIssue('low', 'high')]),
      ],
      new Map(),
    );

    const singleHigh = computeQualityDebt(
      [makeAspect('a', [makeIssue('high', 'high')])],
      new Map(),
    );
    const singleMedium = computeQualityDebt(
      [makeAspect('a', [makeIssue('medium', 'high')])],
      new Map(),
    );
    const singleLow = computeQualityDebt([makeAspect('b', [makeIssue('low', 'high')])], new Map());

    expect(debt.overall).toBeCloseTo(singleHigh.overall + singleMedium.overall + singleLow.overall);
  });

  it('should not attribute debt to a category when the aspect has no registered category', () => {
    const debt = computeQualityDebt(
      [makeAspect('unregistered', [makeIssue('critical', 'high')])],
      new Map(),
    );

    expect(debt.overall).toBeGreaterThan(0);
    expect(debt.byCategory).toEqual({});
  });
});
