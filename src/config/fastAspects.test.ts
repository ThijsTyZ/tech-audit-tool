import { describe, expect, it } from 'vitest';

import { type AspectMetadata } from './aspects';
import { isFastModeEligible } from './fastAspects';
import { type AspectId, type AuditAspect } from '../types';

function buildAspect(overrides: Partial<AspectMetadata> = {}): AspectMetadata {
  return {
    id: 'test-aspect' as AspectId,
    name: 'Test Aspect',
    description: 'A test aspect',
    value: 'test-aspect',
    category: 'quality',
    isPullRequestRelevant: true,
    create: (): AuditAspect => ({
      id: 'test-aspect' as AspectId,
      name: 'Test Aspect',
      run: () =>
        Promise.resolve({
          aspectId: 'test-aspect' as AspectId,
          aspectName: 'Test Aspect',
          score: 100,
          summary: '',
          details: '',
          issues: [],
        }),
    }),
    ...overrides,
  };
}

describe('isFastModeEligible', () => {
  it('accepts a PR-relevant aspect with no Docker/local-tooling/AI requirement', () => {
    expect(isFastModeEligible(buildAspect())).toBe(true);
  });

  it('rejects an aspect that is not PR-relevant', () => {
    expect(isFastModeEligible(buildAspect({ isPullRequestRelevant: false }))).toBe(false);
  });

  it('rejects a Docker-required aspect', () => {
    expect(isFastModeEligible(buildAspect({ isDockerRequired: true }))).toBe(false);
  });

  it('rejects an aspect requiring local tooling', () => {
    expect(isFastModeEligible(buildAspect({ isLocalToolingRequired: true }))).toBe(false);
  });

  it('rejects an aspect explicitly excluded as slow (network/build dependent)', () => {
    expect(isFastModeEligible(buildAspect({ id: 'bundle-budget' as AspectId }))).toBe(false);
    expect(
      isFastModeEligible(buildAspect({ id: 'transitive-vulnerability-depth' as AspectId })),
    ).toBe(false);
  });

  it('rejects an aspect that needs the whole project, not just the staged files', () => {
    expect(isFastModeEligible(buildAspect({ id: 'security-headers' as AspectId }))).toBe(false);
    expect(isFastModeEligible(buildAspect({ id: 'nextjs-patterns' as AspectId }))).toBe(false);
    expect(isFastModeEligible(buildAspect({ id: 'resource-efficiency' as AspectId }))).toBe(false);
  });

  it('rejects an aspect that requires AI', () => {
    const aspect = buildAspect({
      create: (): AuditAspect => ({
        id: 'test-aspect' as AspectId,
        name: 'Test Aspect',
        aiMode: 'required',
        run: () =>
          Promise.resolve({
            aspectId: 'test-aspect' as AspectId,
            aspectName: 'Test Aspect',
            score: 100,
            summary: '',
            details: '',
            issues: [],
          }),
      }),
    });
    expect(isFastModeEligible(aspect)).toBe(false);
  });
});
