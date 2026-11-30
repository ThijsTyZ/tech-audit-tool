import { describe, expect, it } from 'vitest';

import { type AspectMetrics, type EvalBaseline } from './evalScoring';
import {
  collectPromptVersions,
  comparePromptVersions,
  formatPromptVersionDeltas,
  formatPromptVersionDeltasMarkdown,
} from './promptVersionDelta';

function metricsWith(precision: number, recall: number): AspectMetrics {
  return {
    truePositives: 0,
    falsePositives: 0,
    falseNegatives: 0,
    severityMismatches: 0,
    executionFailures: 0,
    cleanRuns: 0,
    cleanFalsePositives: 0,
    precision,
    recall,
    f1: (2 * precision * recall) / (precision + recall),
  };
}

describe('collectPromptVersions', () => {
  it('versions AI aspects, PR-mode keys included, and leaves static aspects out', () => {
    expect(collectPromptVersions(['secrets', 'pr-description@pr', 'documentation'])).toEqual({
      documentation: 1,
      'pr-description@pr': 1,
    });
  });
});

describe('comparePromptVersions', () => {
  const baseline: EvalBaseline = {
    mode: 'ai',
    aspects: { documentation: metricsWith(0.5, 0.5), 'naming-analysis': metricsWith(1, 1) },
    promptVersions: { documentation: 1, 'naming-analysis': 1 },
    models: { documentation: ['claude-opus-5-5'], 'naming-analysis': ['claude-opus-5-5'] },
  };

  it('gives the version change and metric deltas per aspect for the same model', () => {
    const current: EvalBaseline = {
      mode: 'ai',
      aspects: { documentation: metricsWith(0.75, 1), 'naming-analysis': metricsWith(1, 1) },
      promptVersions: { documentation: 2, 'naming-analysis': 1 },
      models: { documentation: ['claude-opus-5-5'], 'naming-analysis': ['claude-opus-5-5'] },
    };

    const [documentation, naming] = comparePromptVersions(baseline, current);

    expect(documentation).toMatchObject({
      aspect: 'documentation',
      baselineVersion: 1,
      currentVersion: 2,
      precisionDelta: 0.25,
      recallDelta: 0.5,
      isComparable: true,
    });
    expect(naming).toMatchObject({ baselineVersion: 1, currentVersion: 1, precisionDelta: 0 });
    expect(formatPromptVersionDeltas(comparePromptVersions(baseline, current))).toContain(
      'documentation    v1 → v2  +0.25        +0.50',
    );
  });

  it('marks a delta as not comparable when another model answered', () => {
    const current: EvalBaseline = {
      mode: 'ai',
      aspects: { documentation: metricsWith(0.5, 0.5) },
      promptVersions: { documentation: 1 },
      models: { documentation: ['gpt-5'] },
    };

    const deltas = comparePromptVersions(baseline, current);

    expect(deltas[0]?.isComparable).toBe(false);
    expect(formatPromptVersionDeltasMarkdown(deltas)).toContain(
      '| `documentation` | v1 | 0.00 | 0.00 | 0.00 | claude-opus-5-5 → gpt-5 (not comparable) |',
    );
  });

  it('marks a delta as not comparable when several models answered, even the same set', () => {
    const mixedModels = ['claude-opus-5-5', 'claude-sonnet-5-5'];
    const mixedBaseline: EvalBaseline = {
      ...baseline,
      models: { documentation: mixedModels },
    };
    const current: EvalBaseline = {
      mode: 'ai',
      aspects: { documentation: metricsWith(0.75, 1) },
      promptVersions: { documentation: 2 },
      models: { documentation: mixedModels },
    };

    expect(comparePromptVersions(mixedBaseline, current)[0]?.isComparable).toBe(false);
  });

  it('handles a baseline written before prompt versioning', () => {
    const olderBaseline: EvalBaseline = {
      mode: 'ai',
      aspects: { documentation: metricsWith(0.5, 0.5) },
    };
    const current: EvalBaseline = {
      mode: 'ai',
      aspects: { documentation: metricsWith(0.5, 0.5), 'pr-description@pr': metricsWith(1, 1) },
      promptVersions: { documentation: 1, 'pr-description@pr': 1 },
      models: { documentation: ['claude-opus-5-5'] },
    };

    const deltas = comparePromptVersions(olderBaseline, current);

    expect(deltas.map((delta) => [delta.baselineVersion, delta.precisionDelta])).toEqual([
      [undefined, 0],
      [undefined, undefined],
    ]);
    expect(formatPromptVersionDeltas(deltas)).toContain('? → v1');
  });
});
