import { describe, it, expect } from 'vitest';

import { computeProductionReadiness } from './ProductionReadinessCalculator';
import { type AspectId, type AspectResult, type AuditCategory } from '../types';

describe('computeProductionReadiness', () => {
  const makeAspect = (
    id: string,
    score: number,
    issues: ReadonlyArray<{ readonly severity: string }> = [],
  ): AspectResult => ({
    aspectId: id as AspectId,
    aspectName: id,
    score,
    summary: '',
    details: '',
    issues: issues.map((item) => ({
      severity: item.severity as 'critical' | 'high' | 'medium',
      message: 'test',
    })),
  });

  const makeCategories = (
    entries: ReadonlyArray<[string, AuditCategory]>,
  ): ReadonlyMap<AspectId, AuditCategory> =>
    new Map(entries.map(([id, cat]) => [id as AspectId, cat]));

  it('should return level 0 for empty results', () => {
    const result = computeProductionReadiness([], new Map());
    expect(result.level).toBe(0);
    expect(result.label).toBe('Not Production Ready');
  });

  it('should compute level from average score', () => {
    const aspects = [
      makeAspect('a', 80),
      makeAspect('b', 60),
      makeAspect('pipeline', 70),
      makeAspect('test-coverage', 70),
    ];
    const categories = makeCategories([
      ['a', 'quality'],
      ['b', 'quality'],
      ['pipeline', 'process'],
      ['test-coverage', 'quality'],
    ]);
    const result = computeProductionReadiness(aspects, categories);
    // Average (80+60+70+70)/4 = 70, floor(70/10) = 7
    expect(result.level).toBe(7);
    expect(result.label).toBe('Production Candidate');
  });

  it('should cap at level 4 for critical security issues', () => {
    const aspects = [makeAspect('sec', 90, [{ severity: 'critical' }]), makeAspect('quality', 90)];
    const categories = makeCategories([
      ['sec', 'security'],
      ['quality', 'quality'],
    ]);
    const result = computeProductionReadiness(aspects, categories);
    expect(result.level).toBeLessThanOrEqual(4);
    expect(result.blockers).toContain('Critical security vulnerabilities must be resolved');
  });

  it('should cap at level 6 when no CI pipeline exists', () => {
    const aspects = [makeAspect('quality', 90)];
    const categories = makeCategories([['quality', 'quality']]);
    const result = computeProductionReadiness(aspects, categories);
    expect(result.level).toBeLessThanOrEqual(6);
    expect(result.blockers).toContain('No CI/CD pipeline detected');
  });

  it('should cap at level 5 when no tests exist', () => {
    const aspects = [makeAspect('quality', 90), makeAspect('pipeline', 80)];
    const categories = makeCategories([
      ['quality', 'quality'],
      ['pipeline', 'process'],
    ]);
    const result = computeProductionReadiness(aspects, categories);
    expect(result.level).toBeLessThanOrEqual(5);
    expect(result.blockers).toContain('No test coverage detected');
  });

  it('should count must-fix and should-improve issues', () => {
    const aspects = [
      makeAspect('sec', 60, [
        { severity: 'critical' },
        { severity: 'high' },
        { severity: 'medium' },
        { severity: 'medium' },
      ]),
    ];
    const categories = makeCategories([['sec', 'security']]);
    const result = computeProductionReadiness(aspects, categories);
    expect(result.mustFixCount).toBe(2); // 1 critical + 1 high
    expect(result.shouldImproveCount).toBe(2); // 2 medium
  });

  it('should not have blockers for fully passing project', () => {
    const aspects = [
      makeAspect('sec', 95),
      makeAspect('pipeline', 90),
      makeAspect('test-coverage', 85),
    ];
    const categories = makeCategories([
      ['sec', 'security'],
      ['pipeline', 'process'],
      ['test-coverage', 'quality'],
    ]);
    const result = computeProductionReadiness(aspects, categories);
    expect(result.blockers).toHaveLength(0);
    expect(result.level).toBeGreaterThanOrEqual(8);
  });
});
