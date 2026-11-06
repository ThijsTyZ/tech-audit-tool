import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { postSkippedAspectsNotice } from './pullRequestPreview';
import { type InlinePoster } from '../reporters/pr/BasePrReporter';
import { type AspectId, type AuditResult } from '../types';

describe('postSkippedAspectsNotice', () => {
  const skippedAspects = [
    {
      aspectId: 'strict-eslint' as AspectId,
      aspectName: 'Strict ESLint Audit',
      reason: 'Docker is not installed',
    },
  ];
  const baseResult: AuditResult = {
    projectName: 'project',
    timestamp: '2026-01-01T00:00:00',
    aspects: [],
    overallScore: 90,
  };

  function createPoster(): InlinePoster {
    return {
      getPlacement: vi.fn(),
      isAlreadyPosted: vi.fn(),
      renderPlan: vi.fn(() => ({ comments: [], skippedAlreadyPosted: 0 })),
      postBatch: vi.fn(() =>
        Promise.resolve({
          postedInline: 0,
          postedFileLevel: 0,
          postedSummary: 0,
          skippedAlreadyPosted: 0,
          hasPostedSkippedAspectsNotice: true,
        }),
      ),
    };
  }

  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts only the notice when aspects were skipped', async () => {
    const poster = createPoster();

    await postSkippedAspectsNotice(poster, { ...baseResult, skippedAspects }, false);

    expect(poster.postBatch).toHaveBeenCalledWith([], undefined, undefined, skippedAspects);
  });

  it('only plans the notice in a dry run', async () => {
    const poster = createPoster();

    await postSkippedAspectsNotice(poster, { ...baseResult, skippedAspects }, true);

    expect(poster.renderPlan).toHaveBeenCalledWith([], undefined, undefined, skippedAspects);
    expect(poster.postBatch).not.toHaveBeenCalled();
  });

  it('does nothing when no aspects were skipped', async () => {
    const poster = createPoster();

    await postSkippedAspectsNotice(poster, baseResult, false);

    expect(poster.postBatch).not.toHaveBeenCalled();
    expect(poster.renderPlan).not.toHaveBeenCalled();
  });
});
