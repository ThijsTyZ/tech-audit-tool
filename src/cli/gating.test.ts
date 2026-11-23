import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  type AspectFailureMode,
  type AspectId,
  type AuditCategory,
  type AuditConfig,
  type AuditResult,
  type FailedAspect,
} from '../types';
import {
  applyAspectFailureGate,
  applyFailUnderThreshold,
  aspectFailureExitCode,
  evaluateAspectFailures,
  hasNoAuditResult,
} from './gating';

const failedSecurityAspect: FailedAspect = {
  aspectId: 'secrets' as AspectId,
  aspectName: 'Secrets',
  reason: 'Timed out after 180s',
  isTimeout: true,
};

const failedQualityAspect: FailedAspect = {
  aspectId: 'naming-analysis' as AspectId,
  aspectName: 'Naming Analysis',
  reason: 'AI provider returned 529',
  isTimeout: false,
};

const aspectCategories = new Map<AspectId, AuditCategory>([
  [failedSecurityAspect.aspectId, 'security'],
  [failedQualityAspect.aspectId, 'quality'],
]);

/** A result in which one aspect ran fine, unless `hasResult` is false. */
function makeResult(failedAspects?: ReadonlyArray<FailedAspect>, hasResult = true): AuditResult {
  return {
    projectName: 'test-project',
    timestamp: '2026-11-14T12:00:00',
    aspects: hasResult
      ? [
          {
            aspectId: 'prettier' as AspectId,
            aspectName: 'Prettier',
            score: 90,
            summary: '',
            details: '',
            issues: [],
          },
        ]
      : [],
    overallScore: hasResult ? 90 : 0,
    ...(failedAspects === undefined ? {} : { failedAspects }),
  };
}

function makeConfig(onAspectFailure?: AspectFailureMode): AuditConfig {
  return onAspectFailure === undefined ? {} : { gate: { onAspectFailure } };
}

describe('aspect failure gate', () => {
  let originalExitCode: typeof process.exitCode;

  beforeEach(() => {
    originalExitCode = process.exitCode;
    process.exitCode = undefined;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.exitCode = originalExitCode;
    vi.restoreAllMocks();
  });

  const bothFailed = makeResult([failedSecurityAspect, failedQualityAspect]);

  describe('evaluateAspectFailures', () => {
    it('fails on every failed aspect with onAspectFailure "fail"', () => {
      const outcome = evaluateAspectFailures(bothFailed, makeConfig('fail'), aspectCategories);

      expect(outcome).toEqual({
        blocking: [failedSecurityAspect, failedQualityAspect],
        warned: [],
      });
    });

    it('only warns about every failed aspect with onAspectFailure "warn"', () => {
      const outcome = evaluateAspectFailures(bothFailed, makeConfig('warn'), aspectCategories);

      expect(outcome).toEqual({
        blocking: [],
        warned: [failedSecurityAspect, failedQualityAspect],
      });
    });

    it('neither fails nor warns with onAspectFailure "ignore"', () => {
      const outcome = evaluateAspectFailures(bothFailed, makeConfig('ignore'), aspectCategories);

      expect(outcome).toEqual({ blocking: [], warned: [] });
    });

    it('by default fails on a failed security aspect and warns about the others', () => {
      const outcome = evaluateAspectFailures(bothFailed, makeConfig(), aspectCategories);

      expect(outcome).toEqual({ blocking: [failedSecurityAspect], warned: [failedQualityAspect] });
    });

    it('falls back to the default with a warning for an invalid value', () => {
      const config = { gate: { onAspectFailure: 'explode' } } as unknown as AuditConfig;

      const outcome = evaluateAspectFailures(bothFailed, config, aspectCategories);

      expect(outcome.blocking).toEqual([failedSecurityAspect]);
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining('invalid gate.onAspectFailure value "explode"'),
      );
    });

    it('fails in every mode when no aspect produced a result', () => {
      const outcome = evaluateAspectFailures(
        makeResult([failedQualityAspect], false),
        makeConfig('ignore'),
        aspectCategories,
      );

      expect(outcome).toEqual({ blocking: [failedQualityAspect], warned: [] });
    });

    it('judges an aspect with an incomplete AI analysis like a failed aspect', () => {
      const partial = makeResult();
      const withPartialAnalysis: AuditResult = {
        ...partial,
        aspects: [
          ...partial.aspects,
          {
            aspectId: 'naming-analysis' as AspectId,
            aspectName: 'Naming Analysis',
            score: 95,
            summary: '',
            details: '',
            issues: [],
            aiCoverage: {
              analysedChunkCount: 1,
              totalChunkCount: 2,
              isTruncated: false,
              invalidItemCount: 0,
            },
          },
        ],
      };
      const expected = {
        aspectId: 'naming-analysis',
        aspectName: 'Naming Analysis',
        reason: 'only 1 of 2 AI calls succeeded, so part of the change was not analysed',
        isTimeout: false,
        isPartialAnalysis: true,
      };

      expect(evaluateAspectFailures(withPartialAnalysis, makeConfig(), aspectCategories)).toEqual({
        blocking: [],
        warned: [expected],
      });
      expect(
        evaluateAspectFailures(withPartialAnalysis, makeConfig('fail'), aspectCategories),
      ).toEqual({ blocking: [expected], warned: [] });
      expect(
        evaluateAspectFailures(withPartialAnalysis, makeConfig('ignore'), aspectCategories),
      ).toEqual({ blocking: [], warned: [] });
    });

    it('does not gate on dropped invalid items alone', () => {
      const result = makeResult();
      const withDroppedItems: AuditResult = {
        ...result,
        aspects: result.aspects.map((aspect) => ({
          ...aspect,
          aiCoverage: {
            analysedChunkCount: 1,
            totalChunkCount: 1,
            isTruncated: false,
            invalidItemCount: 2,
          },
        })),
      };

      expect(
        evaluateAspectFailures(withDroppedItems, makeConfig('fail'), aspectCategories),
      ).toEqual({ blocking: [], warned: [] });
    });

    it('has nothing to report when no aspect failed', () => {
      const outcome = evaluateAspectFailures(makeResult(), makeConfig('fail'), aspectCategories);

      expect(outcome).toEqual({ blocking: [], warned: [] });
    });
  });

  describe('applyAspectFailureGate', () => {
    it('sets the distinct exit code and names the aspect that did not run', () => {
      applyAspectFailureGate({ blocking: [failedSecurityAspect], warned: [] });

      expect(process.exitCode).toBe(aspectFailureExitCode);
      expect(aspectFailureExitCode).toBe(3);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('Aspect "Secrets" did not run (Timed out after 180s)'),
      );
    });

    it('warns without changing the exit code', () => {
      applyAspectFailureGate({ blocking: [], warned: [failedQualityAspect] });

      expect(process.exitCode).toBeUndefined();
      expect(console.warn).toHaveBeenCalledWith(
        expect.stringContaining('Aspect "Naming Analysis" did not run'),
      );
    });

    it('says an aspect with a partial AI analysis is incomplete rather than not run', () => {
      applyAspectFailureGate({
        blocking: [{ ...failedQualityAspect, reason: 'cut off', isPartialAnalysis: true }],
        warned: [],
      });

      expect(process.exitCode).toBe(aspectFailureExitCode);
      expect(console.error).toHaveBeenCalledWith(
        expect.stringContaining('Aspect "Naming Analysis" has an incomplete AI analysis (cut off)'),
      );
    });

    it('stays silent when nothing failed', () => {
      applyAspectFailureGate({ blocking: [], warned: [] });

      expect(process.exitCode).toBeUndefined();
      expect(console.warn).not.toHaveBeenCalled();
      expect(console.error).not.toHaveBeenCalled();
    });

    it('does not hold the placeholder score of a run without results against --fail-under', () => {
      const withoutResults = makeResult([failedQualityAspect], false);

      applyFailUnderThreshold(withoutResults, { failUnder: '95' });

      expect(hasNoAuditResult(withoutResults)).toBe(true);
      expect(hasNoAuditResult(makeResult())).toBe(false);
      expect(process.exitCode).toBeUndefined();
    });

    it('does not hold the placeholder score of a run whose aspects were all skipped against --fail-under', () => {
      const allSkipped: AuditResult = {
        ...makeResult(undefined, false),
        skippedAspects: [
          {
            aspectId: 'eslint' as AspectId,
            aspectName: 'ESLint Configuration',
            reason: 'ESLint is not installed in the project',
          },
        ],
      };

      applyFailUnderThreshold(allSkipped, { failUnder: '95' });

      expect(hasNoAuditResult(allSkipped)).toBe(true);
      expect(process.exitCode).toBeUndefined();
    });

    it('keeps exit code 1 of a run that already failed on its score', () => {
      applyFailUnderThreshold(makeResult(), { failUnder: '95' });
      applyAspectFailureGate({ blocking: [failedSecurityAspect], warned: [] });

      expect(process.exitCode).toBe(1);
    });
  });
});
