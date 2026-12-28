import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditResult } from '../types';
import {
  type BenchmarkSubmission,
  buildBenchmarkSubmission,
  calculatePercentile,
  computeBenchmarkComparison,
  createAnonymousProjectId,
  detectBenchmarkFramework,
  getBenchmarkSizeBucket,
  minimumCohortSize,
  normalizeProjectIdentity,
  parseBenchmarkComparison,
  parseBenchmarkSubmission,
} from './Benchmark';
import { type ProjectProfile } from './ProjectProfileDetector';

const emptyProfile: ProjectProfile = {
  hasReact: false,
  hasVue: false,
  hasAngular: false,
  hasSvelte: false,
  hasNextJs: false,
  hasNuxt: false,
  hasTypeScript: false,
  hasUi: false,
  hasServer: false,
  hasDocker: false,
  hasLodash: false,
  hasTestingSetup: false,
  hasCiPipeline: false,
  hasEslint: false,
  hasPrettier: false,
  hasAiSdk: false,
};

function makeProjectId(seed: string): string {
  return createAnonymousProjectId(seed, 'test-salt');
}

function makeSubmission(
  seed: string,
  securityScore: number,
  overrides?: Partial<BenchmarkSubmission>,
): BenchmarkSubmission {
  return {
    schemaVersion: 1,
    projectId: makeProjectId(seed),
    cohort: { framework: 'react', sizeBucket: 'medium' },
    aspectScores: { security: securityScore },
    ...overrides,
  };
}

function makeResult(): AuditResult {
  return {
    projectName: 'secret-internal-project',
    timestamp: '2026-09-28T12:00:00',
    overallScore: 72.4,
    filesScanned: ['src/secretFeature.ts'],
    aspects: [
      {
        aspectId: 'security' as AspectId,
        aspectName: 'Security',
        score: 80.6,
        summary: 'Hardcoded token in src/secretFeature.ts',
        details: 'const token = "abc"',
        issues: [{ severity: 'high', message: 'Token found', filePath: 'src/secretFeature.ts' }],
      },
      {
        aspectId: 'mutation-testing' as AspectId,
        aspectName: 'Mutation Testing',
        score: 0,
        summary: 'Timed out',
        details: '',
        issues: [{ severity: 'high', message: 'Aspect timed out', isExecutionFailure: true }],
      },
    ],
  };
}

describe('Benchmark', () => {
  describe('detectBenchmarkFramework', () => {
    it('prefers meta-frameworks over their base library', () => {
      expect(detectBenchmarkFramework({ ...emptyProfile, hasNextJs: true, hasReact: true })).toBe(
        'next',
      );
      expect(detectBenchmarkFramework({ ...emptyProfile, hasNuxt: true, hasVue: true })).toBe(
        'nuxt',
      );
    });

    it('falls back to node for servers and other for everything else', () => {
      expect(detectBenchmarkFramework({ ...emptyProfile, hasServer: true })).toBe('node');
      expect(detectBenchmarkFramework(emptyProfile)).toBe('other');
    });
  });

  describe('getBenchmarkSizeBucket', () => {
    it('buckets by scanned file count', () => {
      expect(getBenchmarkSizeBucket(0)).toBe('small');
      expect(getBenchmarkSizeBucket(99)).toBe('small');
      expect(getBenchmarkSizeBucket(100)).toBe('medium');
      expect(getBenchmarkSizeBucket(999)).toBe('medium');
      expect(getBenchmarkSizeBucket(1000)).toBe('large');
    });
  });

  describe('project identity', () => {
    it('maps SSH and HTTPS remotes (with credentials) to the same identity', () => {
      const ssh = normalizeProjectIdentity('git@github.com:Org/Repo.git');
      const https = normalizeProjectIdentity('https://x-token:secret@github.com/org/repo/');
      expect(ssh).toBe('github.com/org/repo');
      expect(https).toBe(ssh);
    });

    it('produces a salted, one-way hex id', () => {
      const identity = 'github.com/org/repo';
      const id = createAnonymousProjectId(identity, 'salt-a');
      expect(id).toMatch(/^[a-f0-9]{64}$/);
      expect(id).not.toContain('repo');
      expect(createAnonymousProjectId(identity, 'salt-b')).not.toBe(id);
      expect(createAnonymousProjectId(identity, 'salt-a')).toBe(id);
    });
  });

  describe('buildBenchmarkSubmission', () => {
    it('contains only rounded aspect scores, the cohort, and the hashed id', () => {
      const projectId = makeProjectId('repo');
      const submission = buildBenchmarkSubmission(
        makeResult(),
        { framework: 'react', sizeBucket: 'small' },
        projectId,
      );

      expect(submission).toEqual({
        schemaVersion: 1,
        projectId,
        cohort: { framework: 'react', sizeBucket: 'small' },
        aspectScores: { security: 81 },
      });
      const serialized = JSON.stringify(submission);
      expect(serialized).not.toContain('secret');
      expect(serialized).not.toContain('Token');
    });

    it('excludes aspects that failed to execute', () => {
      const submission = buildBenchmarkSubmission(
        makeResult(),
        { framework: 'react', sizeBucket: 'small' },
        makeProjectId('repo'),
      );
      expect(submission.aspectScores).not.toHaveProperty('mutation-testing');
    });
  });

  describe('parseBenchmarkSubmission', () => {
    it('accepts a valid submission and drops unknown fields', () => {
      const parsed = parseBenchmarkSubmission({
        ...makeSubmission('a', 70),
        projectName: 'leaky',
        cohort: { framework: 'react', sizeBucket: 'medium', extra: 'x' },
      });

      expect(parsed).toEqual({ isValid: true, submission: makeSubmission('a', 70) });
    });

    it.each([
      ['a non-object', 'nope'],
      ['a wrong schema version', { ...makeSubmission('a', 70), schemaVersion: 2 }],
      ['a non-hash project id', { ...makeSubmission('a', 70), projectId: 'github.com/org/repo' }],
      [
        'an unknown framework',
        { ...makeSubmission('a', 70), cohort: { framework: 'svelte', sizeBucket: 'medium' } },
      ],
      ['an out-of-range score', { ...makeSubmission('a', 70), aspectScores: { security: 101 } }],
      ['a fractional score', { ...makeSubmission('a', 70), aspectScores: { security: 70.5 } }],
      ['no aspect scores', { ...makeSubmission('a', 70), aspectScores: {} }],
      [
        'an invalid aspect id',
        { ...makeSubmission('a', 70), aspectScores: { '../etc/passwd': 50 } },
      ],
      [
        'too many aspects',
        {
          ...makeSubmission('a', 70),
          aspectScores: Object.fromEntries(
            Array.from({ length: 201 }, (_, index) => [`aspect-${index.toString()}`, 50]),
          ),
        },
      ],
    ])('rejects %s', (_label, value) => {
      expect(parseBenchmarkSubmission(value).isValid).toBe(false);
    });
  });

  describe('calculatePercentile', () => {
    it('counts peers below and half of the ties', () => {
      expect(calculatePercentile([10, 20, 30, 40], 35)).toBe(75);
      expect(calculatePercentile([50, 50, 50, 50], 50)).toBe(50);
      expect(calculatePercentile([10, 20, 30, 40], 5)).toBe(0);
      expect(calculatePercentile([10, 20, 30, 40], 99)).toBe(100);
    });

    it('returns 0 without peers', () => {
      expect(calculatePercentile([], 50)).toBe(0);
    });
  });

  describe('computeBenchmarkComparison', () => {
    const cohortPeers = [10, 30, 50, 70, 90].map((score) =>
      makeSubmission(`peer-${score.toString()}`, score),
    );

    it('returns undefined while fewer than the minimum number of projects exist', () => {
      const peers = cohortPeers.slice(0, minimumCohortSize - 1);
      expect(computeBenchmarkComparison(makeSubmission('me', 60), peers)).toBeUndefined();
    });

    it('ranks against the exact cohort when it is large enough', () => {
      const otherCohort = makeSubmission('vue', 100, {
        cohort: { framework: 'vue', sizeBucket: 'small' },
      });
      const me = makeSubmission('peer-50', 50);

      const comparison = computeBenchmarkComparison(me, [...cohortPeers, otherCohort]);

      expect(comparison).toEqual({
        cohort: 'react/medium',
        cohortSize: 5,
        isFallbackCohort: false,
        overallPercentile: 50,
        aspectPercentiles: { security: 50 },
      });
    });

    it('falls back to all projects when the exact cohort is too small', () => {
      const me = makeSubmission('angular', 95, {
        cohort: { framework: 'angular', sizeBucket: 'large' },
      });

      const comparison = computeBenchmarkComparison(me, [...cohortPeers, me]);

      expect(comparison?.cohort).toBe('all');
      expect(comparison?.isFallbackCohort).toBe(true);
      expect(comparison?.cohortSize).toBe(6);
      expect(comparison?.overallPercentile).toBe(92);
    });

    it('omits aspects that too few peers report, and the overall when peers lack them', () => {
      const me = makeSubmission('peer-50', 50, {
        aspectScores: { security: 50, 'rare-aspect': 1 },
      });

      const comparison = computeBenchmarkComparison(me, cohortPeers);

      expect(comparison?.aspectPercentiles).toEqual({ security: 50 });
      expect(comparison).not.toHaveProperty('overallPercentile');
    });

    it('ranks overall by the unweighted mean over the same aspects, ignoring extra peer aspects', () => {
      // Each peer also ran a low-scoring extra aspect; it must not affect the overall comparison.
      const peers = [20, 40, 60, 80, 100].map((score) =>
        makeSubmission(`peer-${score.toString()}`, score, {
          aspectScores: { security: score, eslint: score, 'extra-aspect': 0 },
        }),
      );
      // Mean of security (90) and eslint (50) = 70: above 20/40/60, below 80/100.
      const me = makeSubmission('me', 90, { aspectScores: { security: 90, eslint: 50 } });

      const comparison = computeBenchmarkComparison(me, peers);

      expect(comparison?.overallPercentile).toBe(60);
    });

    it('returns undefined when nothing can be ranked', () => {
      const me = makeSubmission('me', 50, { aspectScores: { 'rare-aspect': 50 } });
      expect(computeBenchmarkComparison(me, cohortPeers)).toBeUndefined();
    });
  });

  describe('parseBenchmarkComparison', () => {
    it('accepts a well-formed response and drops invalid aspect entries', () => {
      expect(
        parseBenchmarkComparison({
          cohort: 'react/medium',
          cohortSize: 9,
          isFallbackCohort: false,
          overallPercentile: 40,
          aspectPercentiles: { security: 30, broken: 'x', huge: 500 },
        }),
      ).toEqual({
        cohort: 'react/medium',
        cohortSize: 9,
        isFallbackCohort: false,
        overallPercentile: 40,
        aspectPercentiles: { security: 30 },
      });
    });

    it('accepts a response without an overall percentile', () => {
      expect(
        parseBenchmarkComparison({
          cohort: 'all',
          cohortSize: 5,
          isFallbackCohort: true,
          aspectPercentiles: {},
        }),
      ).toEqual({ cohort: 'all', cohortSize: 5, isFallbackCohort: true, aspectPercentiles: {} });
    });

    const wellFormed = {
      cohort: 'react/medium',
      cohortSize: 9,
      isFallbackCohort: false,
      overallPercentile: 40,
      aspectPercentiles: {},
    };

    it.each([
      ['a non-object', undefined],
      ['missing fields', { cohort: 'all', overallPercentile: 50 }],
      [
        'an injected cohort label',
        { ...wellFormed, cohort: 'react/medium](https://evil.example)' },
      ],
      ['an unknown cohort label', { ...wellFormed, cohort: 'svelte/small' }],
      ['a cohort size below the anonymity floor', { ...wellFormed, cohortSize: 2 }],
      ['a fractional cohort size', { ...wellFormed, cohortSize: 9.5 }],
      ['a NaN cohort size', { ...wellFormed, cohortSize: Number.NaN }],
      ['a fallback flag that contradicts the cohort', { ...wellFormed, isFallbackCohort: true }],
      ['an out-of-range overall percentile', { ...wellFormed, overallPercentile: 150 }],
    ])('rejects %s', (_label, value) => {
      expect(parseBenchmarkComparison(value)).toBeUndefined();
    });

    it('drops aspect percentiles whose keys are not aspect ids', () => {
      const parsed = parseBenchmarkComparison({
        ...wellFormed,
        aspectPercentiles: { security: 30, '<img src=x onerror=alert(1)>': 10 },
      });
      expect(parsed?.aspectPercentiles).toEqual({ security: 30 });
    });
  });
});
