import { type AspectResult, type AuditResult, type Confidence } from '../types';

/**
 * Confidence levels ordered from least to most confident. The index doubles as
 * a numeric rank for threshold comparisons.
 */
export const allConfidenceLevels: ReadonlyArray<Confidence> = ['low', 'medium', 'high'];

/**
 * Confidence assumed for issues that do not declare one explicitly. Keeping this
 * at `medium` means existing aspects keep their current behaviour: they are only
 * filtered out when the gate threshold is raised above `medium`.
 */
export const defaultConfidence: Confidence = 'medium';

function confidenceRank(confidence: Confidence): number {
  return allConfidenceLevels.indexOf(confidence);
}

/**
 * Resolves the effective confidence of an issue, falling back to
 * {@link defaultConfidence} when the aspect did not declare one.
 */
export function resolveConfidence(confidence: Confidence | undefined): Confidence {
  return confidence ?? defaultConfidence;
}

export interface ConfidenceFilterResult {
  readonly result: AuditResult;
  readonly suppressedCount: number;
}

/**
 * Drops issues whose (effective) confidence is below `minConfidence`. A
 * threshold of `low` is a no-op, so the result is returned unchanged. Scores are
 * not recalculated — they reflect overall code quality, not the visible issue
 * count (mirroring baseline suppression and level filtering).
 */
export function filterResultsByConfidence(
  result: AuditResult,
  minConfidence: Confidence,
): ConfidenceFilterResult {
  if (minConfidence === 'low') {
    return { result, suppressedCount: 0 };
  }

  const threshold = confidenceRank(minConfidence);
  let suppressedCount = 0;

  const filteredAspects: ReadonlyArray<AspectResult> = result.aspects.map(
    (aspect): AspectResult => {
      const keptIssues = aspect.issues.filter((issue) => {
        const isKept = confidenceRank(resolveConfidence(issue.confidence)) >= threshold;
        if (!isKept) {
          suppressedCount++;
        }
        return isKept;
      });
      return { ...aspect, issues: keptIssues };
    },
  );

  return {
    result: { ...result, aspects: filteredAspects },
    suppressedCount,
  };
}
