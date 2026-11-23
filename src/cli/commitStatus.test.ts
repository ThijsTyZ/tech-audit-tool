import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditResult, type FailedAspect } from '../types';
import { describeCommitStatus } from './commitStatus';

const failedSecretsAspect: FailedAspect = {
  aspectId: 'secrets' as AspectId,
  aspectName: 'Secrets',
  reason: 'Timed out after 60s',
  isTimeout: true,
};

function makeResult(overrides: Partial<AuditResult> = {}): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2026-11-17T09:00:00.000Z',
    overallScore: 80,
    aspects: [
      {
        aspectId: 'prettier' as AspectId,
        aspectName: 'Prettier',
        score: 80,
        summary: '',
        details: '',
        issues: [],
      },
    ],
    ...overrides,
  };
}

/** A run in which every aspect was skipped, such as tools that are not installed. */
const allSkipped = makeResult({
  aspects: [],
  overallScore: 0,
  skippedAspects: [
    {
      aspectId: 'typescript' as AspectId,
      aspectName: 'TypeScript Configuration',
      reason: 'TypeScript is not installed in the project',
    },
  ],
});

describe('describeCommitStatus', () => {
  it('names aspects with an incomplete AI analysis separately from aspects that did not run', () => {
    const outcome = describeCommitStatus(
      makeResult(),
      undefined,
      [],
      [
        failedSecretsAspect,
        {
          aspectId: 'naming-analysis' as AspectId,
          aspectName: 'Naming Analysis',
          reason: 'cut off',
          isTimeout: false,
          isPartialAnalysis: true,
        },
      ],
    );

    expect(outcome).toEqual({
      isFailed: true,
      description: 'Score: 80/100 (did not run: Secrets; incomplete AI analysis: Naming Analysis)',
    });
  });

  it('fails a score below the threshold and shows the score', () => {
    expect(describeCommitStatus(makeResult(), 95, [], [])).toEqual({
      isFailed: true,
      description: 'Score: 80/100 (below threshold 95)',
    });
  });

  it('passes a score that meets the threshold', () => {
    expect(describeCommitStatus(makeResult(), 70, [], [])).toEqual({
      isFailed: false,
      description: 'Score: 80/100',
    });
  });

  it('neither fails nor shows the placeholder score of a run whose aspects were all skipped', () => {
    expect(describeCommitStatus(allSkipped, 95, [], [])).toEqual({
      isFailed: false,
      description: 'No score: no aspect produced a result',
    });
  });

  it('still fails a run without results on its blocking failed aspects and budget overruns', () => {
    const outcome = describeCommitStatus(
      { ...allSkipped, failedAspects: [failedSecretsAspect] },
      95,
      [{ label: 'total', debt: 120, budget: 100 }],
      [failedSecretsAspect],
    );

    expect(outcome).toEqual({
      isFailed: true,
      description:
        'No score: no aspect produced a result (over budget: total; did not run: Secrets)',
    });
  });
});
