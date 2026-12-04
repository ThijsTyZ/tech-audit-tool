import { describe, expect, it } from 'vitest';

import { type AspectId, type AspectResult, type AuditIssue, type AuditResult } from '../types';
import {
  allConfidenceLevels,
  defaultConfidence,
  filterResultsByConfidence,
  resolveConfidence,
} from './confidenceFilter';

function makeAspectId(value: string): AspectId {
  return value as AspectId;
}

function makeIssue(overrides: Partial<AuditIssue> = {}): AuditIssue {
  return {
    severity: 'medium',
    message: 'Test issue',
    ...overrides,
  };
}

function makeAspectResult(issues: ReadonlyArray<AuditIssue> = []): AspectResult {
  return {
    aspectId: makeAspectId('test-aspect'),
    aspectName: 'Test Aspect',
    score: 80,
    summary: 'Test summary',
    details: 'Test details',
    issues,
  };
}

function makeAuditResult(aspects: ReadonlyArray<AspectResult> = []): AuditResult {
  return {
    projectName: 'Test Project',
    timestamp: '2024-01-01T00:00:00',
    aspects,
    overallScore: 80,
  };
}

describe('allConfidenceLevels', () => {
  it('should contain the three confidence levels from least to most confident', () => {
    expect(allConfidenceLevels).toStrictEqual(['low', 'medium', 'high']);
  });
});

describe('resolveConfidence', () => {
  it('should return the explicit confidence when set', () => {
    expect(resolveConfidence('high')).toBe('high');
    expect(resolveConfidence('low')).toBe('low');
  });

  it('should fall back to the default confidence when undefined', () => {
    expect(resolveConfidence(undefined)).toBe(defaultConfidence);
    expect(defaultConfidence).toBe('medium');
  });
});

describe('filterResultsByConfidence', () => {
  it('keeps a finding a second model disputed, even below the threshold', () => {
    const disputed = makeIssue({
      severity: 'critical',
      confidence: 'low',
      consensus: { status: 'disputed', verifier: 'openai:gpt-5:medium' },
    });
    const shaky = makeIssue({ confidence: 'low' });

    const { result, suppressedCount } = filterResultsByConfidence(
      makeAuditResult([makeAspectResult([disputed, shaky])]),
      'high',
    );

    expect(result.aspects[0]?.issues).toEqual([disputed]);
    expect(suppressedCount).toBe(1);
  });

  it('should return the original result unchanged for a low threshold (no-op)', () => {
    const result = makeAuditResult([makeAspectResult([makeIssue({ confidence: 'low' })])]);

    const filtered = filterResultsByConfidence(result, 'low');

    expect(filtered.result).toBe(result);
    expect(filtered.suppressedCount).toBe(0);
  });

  it('should drop low-confidence issues when threshold is medium', () => {
    const result = makeAuditResult([
      makeAspectResult([
        makeIssue({ confidence: 'low', message: 'shaky' }),
        makeIssue({ confidence: 'high', message: 'solid' }),
      ]),
    ]);

    const filtered = filterResultsByConfidence(result, 'medium');

    const [aspect] = filtered.result.aspects;
    expect(aspect?.issues).toHaveLength(1);
    expect(aspect?.issues[0]?.message).toBe('solid');
    expect(filtered.suppressedCount).toBe(1);
  });

  it('should keep only high-confidence issues when threshold is high', () => {
    const result = makeAuditResult([
      makeAspectResult([
        makeIssue({ confidence: 'low' }),
        makeIssue({ confidence: 'medium' }),
        makeIssue({ confidence: 'high', message: 'solid' }),
      ]),
    ]);

    const filtered = filterResultsByConfidence(result, 'high');

    const [aspect] = filtered.result.aspects;
    expect(aspect?.issues).toHaveLength(1);
    expect(aspect?.issues[0]?.message).toBe('solid');
    expect(filtered.suppressedCount).toBe(2);
  });

  it('should treat issues without an explicit confidence as medium', () => {
    const result = makeAuditResult([makeAspectResult([makeIssue()])]);

    expect(filterResultsByConfidence(result, 'medium').result.aspects[0]?.issues).toHaveLength(1);
    expect(filterResultsByConfidence(result, 'high').result.aspects[0]?.issues).toHaveLength(0);
  });

  it('should not recalculate scores when issues are filtered out', () => {
    const result = makeAuditResult([makeAspectResult([makeIssue({ confidence: 'low' })])]);

    const filtered = filterResultsByConfidence(result, 'high');

    expect(filtered.result.aspects[0]?.score).toBe(80);
    expect(filtered.result.overallScore).toBe(80);
  });

  it('should count suppressed issues across multiple aspects', () => {
    const result = makeAuditResult([
      makeAspectResult([makeIssue({ confidence: 'low' })]),
      makeAspectResult([makeIssue({ confidence: 'low' }), makeIssue({ confidence: 'high' })]),
    ]);

    const filtered = filterResultsByConfidence(result, 'medium');

    expect(filtered.suppressedCount).toBe(2);
  });
});
