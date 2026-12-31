import { describe, expect, it } from 'vitest';

import { markIntroduced } from './changeAttribution';

describe('markIntroduced', () => {
  it('matches base findings on the same line first, then by message', () => {
    const findings = [
      { message: 'polls', line: 1 },
      { message: 'polls', line: 5 },
      { message: 'polls', line: 9 },
    ];
    const base = [
      { message: 'polls', line: 5 },
      { message: 'polls', line: 7 },
    ];
    expect(markIntroduced(findings, base)).toEqual([
      { message: 'polls', line: 1 },
      { message: 'polls', line: 5 },
      { message: 'polls', line: 9, isIntroducedByChange: true },
    ]);
  });

  it('marks every finding as introduced without base findings', () => {
    expect(markIntroduced([{ message: 'missing .dockerignore' }], [])).toEqual([
      { message: 'missing .dockerignore', isIntroducedByChange: true },
    ]);
  });
});
