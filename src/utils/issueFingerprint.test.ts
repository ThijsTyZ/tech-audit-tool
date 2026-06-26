import { describe, expect, it } from 'vitest';

import { type AspectId, type AuditIssue } from '../types';
import { computeIssueFingerprint } from './issueFingerprint';

const aspectId = 'example-aspect' as AspectId;

function makeIssue(overrides: Partial<AuditIssue> = {}): AuditIssue {
  return {
    severity: 'medium',
    message: 'Avoid using any',
    filePath: 'src/foo.ts',
    line: 10,
    ...overrides,
  };
}

describe('computeIssueFingerprint', () => {
  it('produces identical fingerprints for the same issue', () => {
    expect(computeIssueFingerprint(aspectId, makeIssue())).toBe(
      computeIssueFingerprint(aspectId, makeIssue()),
    );
  });

  it('is stable across line-number shifts', () => {
    const atLine10 = computeIssueFingerprint(aspectId, makeIssue({ line: 10 }));
    const atLine99 = computeIssueFingerprint(aspectId, makeIssue({ line: 99 }));
    expect(atLine10).toBe(atLine99);
  });

  it('is stable across whitespace differences in the message', () => {
    const compact = computeIssueFingerprint(aspectId, makeIssue({ message: 'Avoid using any' }));
    const spaced = computeIssueFingerprint(
      aspectId,
      makeIssue({ message: '  Avoid   using\tany  ' }),
    );
    expect(compact).toBe(spaced);
  });

  it('is stable across whitespace differences in the snippet', () => {
    const a = computeIssueFingerprint(aspectId, makeIssue({ snippet: 'const x = 1;' }));
    const b = computeIssueFingerprint(aspectId, makeIssue({ snippet: '  const   x = 1; ' }));
    expect(a).toBe(b);
  });

  it('differs for different files', () => {
    expect(computeIssueFingerprint(aspectId, makeIssue({ filePath: 'src/a.ts' }))).not.toBe(
      computeIssueFingerprint(aspectId, makeIssue({ filePath: 'src/b.ts' })),
    );
  });

  it('differs for different messages', () => {
    expect(computeIssueFingerprint(aspectId, makeIssue({ message: 'one' }))).not.toBe(
      computeIssueFingerprint(aspectId, makeIssue({ message: 'two' })),
    );
  });

  it('differs for different aspects', () => {
    expect(computeIssueFingerprint('aspect-a' as AspectId, makeIssue())).not.toBe(
      computeIssueFingerprint('aspect-b' as AspectId, makeIssue()),
    );
  });
});
