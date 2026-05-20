import { describe, expect, it } from 'vitest';

import { type AspectId, type AspectResult, type AuditIssue, type AuditResult } from '../types';
import { allSeverityLevels, filterResultsByLevel } from './levelFilter';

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

describe('allSeverityLevels', () => {
  it('should contain all five severity levels', () => {
    expect(allSeverityLevels).toHaveLength(5);
    expect(allSeverityLevels).toContain('critical');
    expect(allSeverityLevels).toContain('high');
    expect(allSeverityLevels).toContain('medium');
    expect(allSeverityLevels).toContain('low');
    expect(allSeverityLevels).toContain('info');
  });
});

describe('filterResultsByLevel', () => {
  it('should return the original result unchanged when levels is empty', () => {
    const result = makeAuditResult([makeAspectResult([makeIssue({ severity: 'critical' })])]);

    expect(filterResultsByLevel(result, [])).toBe(result);
  });

  it('should return the original result unchanged when all severity levels are provided', () => {
    const result = makeAuditResult([makeAspectResult([makeIssue({ severity: 'high' })])]);

    expect(filterResultsByLevel(result, allSeverityLevels)).toBe(result);
  });

  it('should filter out issues whose severity is not in the provided levels', () => {
    const issues: ReadonlyArray<AuditIssue> = [
      makeIssue({ severity: 'critical' }),
      makeIssue({ severity: 'high' }),
      makeIssue({ severity: 'medium' }),
      makeIssue({ severity: 'low' }),
      makeIssue({ severity: 'info' }),
    ];
    const result = makeAuditResult([makeAspectResult(issues)]);

    const filtered = filterResultsByLevel(result, ['critical', 'high']);

    const firstAspect = filtered.aspects[0];
    expect(firstAspect?.issues).toHaveLength(2);
    expect(
      firstAspect?.issues.every((issue) => ['critical', 'high'].includes(issue.severity)),
    ).toBe(true);
  });

  it('should set totalIssueCount to original count when filtering reduces issues', () => {
    const issues: ReadonlyArray<AuditIssue> = [
      makeIssue({ severity: 'critical' }),
      makeIssue({ severity: 'low' }),
      makeIssue({ severity: 'info' }),
    ];
    const result = makeAuditResult([makeAspectResult(issues)]);

    const filtered = filterResultsByLevel(result, ['critical']);

    const firstAspect = filtered.aspects[0];
    expect(firstAspect?.issues).toHaveLength(1);
    expect(firstAspect?.totalIssueCount).toBe(3);
  });

  it('should set totalIssueCount even when all issues are filtered out', () => {
    const issues: ReadonlyArray<AuditIssue> = [
      makeIssue({ severity: 'low' }),
      makeIssue({ severity: 'info' }),
    ];
    const result = makeAuditResult([makeAspectResult(issues)]);

    const filtered = filterResultsByLevel(result, ['critical']);

    const firstAspect = filtered.aspects[0];
    expect(firstAspect?.issues).toHaveLength(0);
    expect(firstAspect?.totalIssueCount).toBe(2);
  });

  it('should preserve issues whose severity matches the filter', () => {
    const issues: ReadonlyArray<AuditIssue> = [
      makeIssue({ severity: 'medium', message: 'Medium issue' }),
      makeIssue({ severity: 'low', message: 'Low issue' }),
    ];
    const result = makeAuditResult([makeAspectResult(issues)]);

    const filtered = filterResultsByLevel(result, ['medium']);

    const firstAspect = filtered.aspects[0];
    expect(firstAspect?.issues).toHaveLength(1);
    expect(firstAspect?.issues[0]?.message).toBe('Medium issue');
  });

  it('should preserve the original score even when issues are filtered', () => {
    const issues: ReadonlyArray<AuditIssue> = [
      makeIssue({ severity: 'critical' }),
      makeIssue({ severity: 'low' }),
    ];
    const aspect = makeAspectResult(issues);
    const result = makeAuditResult([aspect]);

    const filtered = filterResultsByLevel(result, ['critical']);

    expect(filtered.overallScore).toBe(result.overallScore);
    expect(filtered.aspects[0]?.score).toBe(aspect.score);
  });

  it('should preserve top-level result metadata after filtering', () => {
    const result = makeAuditResult([makeAspectResult([makeIssue({ severity: 'high' })])]);

    const filtered = filterResultsByLevel(result, ['critical']);

    expect(filtered.projectName).toBe(result.projectName);
    expect(filtered.timestamp).toBe(result.timestamp);
    expect(filtered.isPullRequestMode).toBe(result.isPullRequestMode);
  });

  it('should handle multiple aspects independently', () => {
    const aspects: ReadonlyArray<AspectResult> = [
      makeAspectResult([makeIssue({ severity: 'critical' }), makeIssue({ severity: 'low' })]),
      makeAspectResult([makeIssue({ severity: 'medium' }), makeIssue({ severity: 'high' })]),
    ];
    const result = makeAuditResult(aspects);

    const filtered = filterResultsByLevel(result, ['critical', 'high']);

    expect(filtered.aspects[0]?.issues).toHaveLength(1);
    expect(filtered.aspects[0]?.issues[0]?.severity).toBe('critical');
    expect(filtered.aspects[1]?.issues).toHaveLength(1);
    expect(filtered.aspects[1]?.issues[0]?.severity).toBe('high');
  });

  it('should return empty issues array for aspects with no matching severity', () => {
    const result = makeAuditResult([makeAspectResult([makeIssue({ severity: 'info' })])]);

    const filtered = filterResultsByLevel(result, ['critical']);

    expect(filtered.aspects[0]?.issues).toHaveLength(0);
  });

  it('should handle a result with no aspects', () => {
    const result = makeAuditResult([]);

    const filtered = filterResultsByLevel(result, ['critical', 'high']);

    expect(filtered.aspects).toHaveLength(0);
    expect(filtered).not.toBe(result);
  });
});
