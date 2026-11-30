import { describe, expect, it } from 'vitest';

import { type ExpectedIssue } from './evalCorpus';
import {
  type AspectMetrics,
  type ReportedIssue,
  buildBaseline,
  computeMetrics,
  findImprovements,
  findRegressions,
  formatMetricsMarkdown,
  formatMetricsTable,
  matchFixtureIssues,
  mergeAspectCounts,
  parseBaseline,
} from './evalScoring';
import { type AspectId, type AuditIssue } from '../types';

const secrets = 'secrets' as AspectId;
const pipeline = 'pipeline' as AspectId;

function reported(aspect: AspectId, issue: Partial<AuditIssue>): ReportedIssue {
  return { aspect, issue: { severity: 'high', message: 'finding', ...issue } };
}

function expected(issue: Omit<ExpectedIssue, 'aspect'>, aspect = secrets): ExpectedIssue {
  return { aspect, ...issue };
}

function metrics(precision: number, recall: number, executionFailures = 0): AspectMetrics {
  return {
    truePositives: 1,
    falsePositives: 0,
    falseNegatives: 0,
    severityMismatches: 0,
    executionFailures,
    cleanRuns: 0,
    cleanFalsePositives: 0,
    precision,
    recall,
    f1: 1,
  };
}

describe('matchFixtureIssues', () => {
  it('matches by file and line within the tolerance', () => {
    const result = matchFixtureIssues(
      'demo',
      [secrets],
      [expected({ file: 'src/a.ts', line: 10 })],
      [reported(secrets, { filePath: 'src/a.ts', line: 12 })],
      2,
    );

    expect(result.countsByAspect.get(secrets)).toMatchObject({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
    });
  });

  it('counts a report outside the tolerance as both a miss and a false positive', () => {
    const result = matchFixtureIssues(
      'demo',
      [secrets],
      [expected({ file: 'src/a.ts', line: 10, note: 'key' })],
      [reported(secrets, { filePath: 'src/a.ts', line: 13, message: 'far away' })],
      2,
    );

    expect(result.countsByAspect.get(secrets)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
    });
    expect(result.falseNegatives).toEqual([
      { fixture: 'demo', aspect: secrets, file: 'src/a.ts', line: 10, message: 'key' },
    ]);
    expect(result.falsePositives).toEqual([
      { fixture: 'demo', aspect: secrets, file: 'src/a.ts', line: 13, message: 'far away' },
    ]);
  });

  it('consumes each report at most once, preferring the closest line', () => {
    const result = matchFixtureIssues(
      'demo',
      [secrets],
      [expected({ file: 'src/a.ts', line: 5 }), expected({ file: 'src/a.ts', line: 7 })],
      [
        reported(secrets, { filePath: 'src/a.ts', line: 7 }),
        reported(secrets, { filePath: 'src/a.ts', line: 5 }),
      ],
    );

    expect(result.countsByAspect.get(secrets)).toMatchObject({
      truePositives: 2,
      falsePositives: 0,
      falseNegatives: 0,
    });
  });

  it.each([
    ['in file order', [10, 12]],
    ['in reverse order', [12, 10]],
  ])(
    'finds the maximum matching for overlapping candidates regardless of annotation order (%s)',
    (_label, lines) => {
      const result = matchFixtureIssues(
        'demo',
        [secrets],
        lines.map((line) => expected({ file: 'src/a.ts', line })),
        [
          reported(secrets, { filePath: 'src/a.ts', line: 11 }),
          reported(secrets, { filePath: 'src/a.ts', line: 8 }),
        ],
        2,
      );

      expect(result.countsByAspect.get(secrets)).toMatchObject({
        truePositives: 2,
        falsePositives: 0,
        falseNegatives: 0,
      });
    },
  );

  it('matches file-less issues case-insensitively by message and never across aspects', () => {
    const result = matchFixtureIssues(
      'demo',
      [secrets, pipeline],
      [expected({ messageIncludes: 'no TEST step' }, pipeline)],
      [
        reported(secrets, { message: 'No test step detected' }),
        reported(pipeline, { message: 'No test step detected in CI pipeline' }),
      ],
    );

    expect(result.countsByAspect.get(pipeline)).toMatchObject({ truePositives: 1 });
    expect(result.countsByAspect.get(secrets)).toMatchObject({ falsePositives: 1 });
  });

  it('requires a line on the report when the annotation has one', () => {
    const result = matchFixtureIssues(
      'demo',
      [secrets],
      [expected({ file: 'src/a.ts', line: 3 })],
      [reported(secrets, { filePath: 'src/a.ts' })],
    );

    expect(result.countsByAspect.get(secrets)).toMatchObject({
      truePositives: 0,
      falseNegatives: 1,
      falsePositives: 1,
    });
  });

  it('tracks severity mismatches and execution failures without treating them as findings', () => {
    const result = matchFixtureIssues(
      'demo',
      [secrets],
      [expected({ file: 'src/a.ts', severity: 'critical' })],
      [
        reported(secrets, { filePath: String.raw`src\a.ts`, severity: 'medium' }),
        reported(secrets, { message: 'Aspect failed', isExecutionFailure: true }),
      ],
    );

    expect(result.countsByAspect.get(secrets)).toEqual({
      truePositives: 1,
      falsePositives: 0,
      falseNegatives: 0,
      severityMismatches: 1,
      executionFailures: 1,
      cleanRuns: 0,
      cleanFalsePositives: 0,
    });
  });

  it('counts every finding on a clean fixture as a clean false positive', () => {
    const result = matchFixtureIssues(
      'clean',
      [secrets, pipeline],
      [],
      [reported(secrets, { filePath: 'a.ts' })],
      undefined,
      true,
    );

    expect(result.countsByAspect.get(secrets)).toMatchObject({
      falsePositives: 1,
      cleanRuns: 1,
      cleanFalsePositives: 1,
    });
    expect(result.countsByAspect.get(pipeline)).toMatchObject({
      cleanRuns: 1,
      cleanFalsePositives: 0,
    });
  });

  it('only matches a PR-mode annotation to a finding with the same diff classification', () => {
    const result = matchFixtureIssues(
      'pr',
      [secrets],
      [expected({ file: 'a.ts', line: 3, diff: 'in-diff' })],
      [{ ...reported(secrets, { filePath: 'a.ts', line: 3 }), classification: 'pre-existing' }],
    );

    expect(result.countsByAspect.get(secrets)).toMatchObject({
      truePositives: 0,
      falsePositives: 1,
      falseNegatives: 1,
    });
  });

  it('reports zero counts for an aspect that found nothing on a clean fixture', () => {
    const result = matchFixtureIssues('clean', [pipeline], [], []);

    expect(result.countsByAspect.get(pipeline)).toMatchObject({
      truePositives: 0,
      falsePositives: 0,
      falseNegatives: 0,
    });
  });
});

describe('mergeAspectCounts', () => {
  it('sums counts per aspect across fixtures', () => {
    const first = matchFixtureIssues(
      'a',
      [secrets],
      [expected({ file: 'x.ts' })],
      [reported(secrets, { filePath: 'x.ts' })],
    );
    const second = matchFixtureIssues(
      'b',
      [secrets, pipeline],
      [],
      [reported(secrets, { filePath: 'y.ts' })],
    );

    const merged = mergeAspectCounts([first.countsByAspect, second.countsByAspect]);

    expect(merged.get(secrets)).toMatchObject({ truePositives: 1, falsePositives: 1 });
    expect(merged.get(pipeline)).toMatchObject({ truePositives: 0, falsePositives: 0 });
  });
});

describe('computeMetrics', () => {
  it('computes rounded precision, recall and F1', () => {
    expect(
      computeMetrics({
        truePositives: 2,
        falsePositives: 1,
        falseNegatives: 1,
        severityMismatches: 0,
        executionFailures: 0,
        cleanRuns: 0,
        cleanFalsePositives: 0,
      }),
    ).toMatchObject({ precision: 0.6667, recall: 0.6667, f1: 0.6667 });
  });

  it('treats an aspect that reports and expects nothing as perfect', () => {
    expect(
      computeMetrics({
        truePositives: 0,
        falsePositives: 0,
        falseNegatives: 0,
        severityMismatches: 0,
        executionFailures: 0,
        cleanRuns: 0,
        cleanFalsePositives: 0,
      }),
    ).toMatchObject({ precision: 1, recall: 1, f1: 1 });
  });

  it('scores zero F1 when nothing correct was found', () => {
    expect(
      computeMetrics({
        truePositives: 0,
        falsePositives: 2,
        falseNegatives: 1,
        severityMismatches: 0,
        executionFailures: 0,
        cleanRuns: 0,
        cleanFalsePositives: 0,
      }),
    ).toMatchObject({ precision: 0, recall: 0, f1: 0 });
  });
});

describe('baseline comparison', () => {
  const baseline = buildBaseline(
    'static',
    new Map([
      [pipeline, metrics(1, 0.5)],
      [secrets, metrics(0.8, 1)],
    ]),
  );

  it('builds a baseline keyed by aspect in sorted order', () => {
    expect(Object.keys(baseline.aspects)).toEqual(['pipeline', 'secrets']);
    expect(baseline.mode).toBe('static');
  });

  it('flags precision and recall drops, new execution failures and missing aspects', () => {
    const regressions = findRegressions(baseline, new Map([[pipeline, metrics(0.9, 0.4, 1)]]));

    expect(regressions).toEqual([
      { aspect: 'pipeline', reason: 'precision 1.00 → 0.90' },
      { aspect: 'pipeline', reason: 'recall 0.50 → 0.40' },
      { aspect: 'pipeline', reason: 'execution failures 0 → 1' },
      { aspect: 'secrets', reason: 'missing from this run' },
    ]);
  });

  it('accepts unchanged metrics and reports improvements and new aspects', () => {
    const current = new Map([
      [pipeline, metrics(1, 0.5)],
      [secrets, metrics(0.9, 1)],
      ['todo-comments' as AspectId, metrics(1, 1)],
    ]);

    expect(findRegressions(baseline, current)).toEqual([]);
    expect(findImprovements(baseline, current)).toEqual(['secrets', 'todo-comments']);
  });
});

describe('parseBaseline', () => {
  it('round-trips a built baseline', () => {
    const baseline = buildBaseline('ai', new Map([[secrets, metrics(1, 1)]]));

    expect(parseBaseline(structuredClone(baseline))).toEqual(baseline);
  });

  it('round-trips the prompt versions and models of an AI run', () => {
    const baseline = buildBaseline('ai', new Map([[secrets, metrics(1, 1)]]), {
      promptVersions: { secrets: 2 },
      models: { secrets: ['claude-opus-5-5'] },
    });

    expect(parseBaseline(structuredClone(baseline))).toEqual(baseline);
  });

  it('drops malformed prompt versions and models instead of trusting them', () => {
    const parsed = parseBaseline({
      mode: 'ai',
      aspects: { secrets: metrics(1, 1) },
      promptVersions: { secrets: 'two' },
      models: { secrets: 'claude-opus-5-5' },
    });

    expect(parsed).toEqual({ mode: 'ai', aspects: { secrets: metrics(1, 1) } });
  });

  it.each([
    ['null', null],
    ['an unknown mode', { mode: 'fast', aspects: {} }],
    ['missing aspects', { mode: 'static' }],
    ['non-numeric metrics', { mode: 'static', aspects: { secrets: { precision: 'high' } } }],
  ])('rejects %s', (_label, value) => {
    expect(parseBaseline(value)).toBeUndefined();
  });
});

describe('formatMetricsTable', () => {
  it('renders an aligned table sorted by aspect', () => {
    const table = formatMetricsTable(
      new Map([
        [secrets, metrics(1, 0.5)],
        [pipeline, metrics(0.25, 1)],
      ]),
    );
    const lines = table.split('\n');

    expect(lines[0]).toMatch(/^Aspect\s+TP\s+FP\s+FN\s+Precision\s+Recall\s+F1/);
    expect(lines[2]).toMatch(/^pipeline\s+1\s+0\s+0\s+0\.25\s+1\.00/);
    expect(lines[3]).toMatch(/^secrets\s+1\s+0\s+0\s+1\.00\s+0\.50/);
    expect(new Set(lines.map((line) => line.length)).size).toBe(1);
  });

  it('shows the clean false positives per clean run, or a dash without clean runs', () => {
    const table = formatMetricsTable(
      new Map([
        [secrets, { ...metrics(1, 1), cleanRuns: 3, cleanFalsePositives: 1 }],
        [pipeline, metrics(1, 1)],
      ]),
    );
    const lines = table.split('\n');

    expect(lines[2]).toMatch(/^pipeline.*\s-$/);
    expect(lines[3]).toMatch(/^secrets.*\s1\/3$/);
  });
});

describe('formatMetricsMarkdown', () => {
  it('renders a Markdown table sorted by aspect', () => {
    const markdown = formatMetricsMarkdown(
      new Map([
        [secrets, metrics(1, 0.5)],
        [pipeline, metrics(0.25, 1)],
      ]),
    );

    expect(markdown.split('\n')).toEqual([
      '| Aspect | TP | FP | FN | Precision | Recall | F1 | Sev≠ | Err | Clean FP |',
      '| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |',
      '| `pipeline` | 1 | 0 | 0 | 0.25 | 1.00 | 1.00 | 0 | 0 | - |',
      '| `secrets` | 1 | 0 | 0 | 1.00 | 0.50 | 1.00 | 0 | 0 | - |',
    ]);
  });
});
