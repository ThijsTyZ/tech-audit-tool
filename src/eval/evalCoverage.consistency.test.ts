import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { loadEvalFixtures } from './evalCorpus';
import { getAvailableAspects } from '../config/aspects';

/**
 * PR-relevant aspects the corpus does not cover yet, each with the reason. This list may only
 * shrink: an entry whose aspect gained coverage fails the second test until it is removed, and
 * `maxUncoveredAspects` caps its length. Lower the cap with every removal; never raise it.
 */
const uncoveredAspects: ReadonlyMap<string, string> = new Map<string, string>();
const maxUncoveredAspects = 0;

/**
 * Guards the eval corpus's breadth: every PR-relevant aspect that can run deterministically in the
 * eval (no Docker, no locally installed tooling, no required AI) has at least one fixture, in
 * static or PR mode, so a regression in it moves the eval baseline.
 */
describe('eval corpus coverage', () => {
  const corpusDirectory = path.resolve(__dirname, '../../eval/fixtures');

  const evaluableAspectIds = getAvailableAspects()
    .filter(
      (metadata) =>
        metadata.isPullRequestRelevant === true &&
        metadata.isDockerRequired !== true &&
        metadata.isLocalToolingRequired !== true &&
        metadata.create().aiMode !== 'required',
    )
    .map((metadata) => metadata.id as string);

  const loadCoveredAspectIds = async (): Promise<ReadonlySet<string>> => {
    const fixtures = await loadEvalFixtures(corpusDirectory);
    return new Set(fixtures.flatMap((fixture) => fixture.aspects as ReadonlyArray<string>));
  };

  it('finds the PR-relevant aspects the eval can run', () => {
    // Sanity check, so a filter bug cannot make the coverage check below pass vacuously.
    expect(evaluableAspectIds.length).toBeGreaterThan(30);
    expect(evaluableAspectIds).toContain('secrets');
    expect(evaluableAspectIds).not.toContain('sonarjs');
  });

  it('has a fixture for every PR-relevant aspect the eval can run', async () => {
    const coveredAspectIds = await loadCoveredAspectIds();
    const missing = evaluableAspectIds.filter(
      (id) => !coveredAspectIds.has(id) && !uncoveredAspects.has(id),
    );

    expect(
      missing.join(', '),
      'PR-relevant aspects without an eval fixture — add one under eval/fixtures/',
    ).toBe('');
  });

  it('only lists aspects in the allowlist that are evaluable and still uncovered', async () => {
    const coveredAspectIds = await loadCoveredAspectIds();
    const stale = [...uncoveredAspects.keys()].filter(
      (id) => coveredAspectIds.has(id) || !evaluableAspectIds.includes(id),
    );

    expect(stale.join(', '), 'Remove these entries from uncoveredAspects').toBe('');
    expect(uncoveredAspects.size).toBeLessThanOrEqual(maxUncoveredAspects);
  });
});
