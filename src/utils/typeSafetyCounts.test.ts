import { describe, expect, it } from 'vitest';

import {
  countNonNullAssertions,
  countTypeSafetyDeltaInDiff,
  countTypeSafetyInLine,
} from './typeSafetyCounts';

describe('countNonNullAssertions', () => {
  it('counts member access, index, call and trailing assertions', () => {
    expect(countNonNullAssertions('const name = user!.profile![0]!.name;')).toBe(3);
    expect(countNonNullAssertions('callback!();')).toBe(1);
    expect(countNonNullAssertions('return value!')).toBe(1);
  });

  it('ignores negation, inequality, strings and comments', () => {
    expect(countNonNullAssertions('if (!ready && a !== b && c != d) {}')).toBe(0);
    expect(countNonNullAssertions("toast('Saved!');")).toBe(0);
    expect(countNonNullAssertions('// value!.name')).toBe(0);
  });
});

describe('countTypeSafetyInLine', () => {
  it('counts any annotations, any casts, assertions and non-null assertions', () => {
    expect(countTypeSafetyInLine('function f(input: any) { return input as any; }')).toEqual({
      anyUsages: 2,
      typeAssertions: 0,
      nonNullAssertions: 0,
    });
    expect(countTypeSafetyInLine('const user = data as unknown as User;')).toEqual({
      anyUsages: 0,
      typeAssertions: 1,
      nonNullAssertions: 0,
    });
    expect(countTypeSafetyInLine('const el = ref.current! as HTMLElement;')).toEqual({
      anyUsages: 0,
      typeAssertions: 1,
      nonNullAssertions: 1,
    });
  });

  it('skips const assertions, imports and JSON.parse casts', () => {
    const empty = { anyUsages: 0, typeAssertions: 0, nonNullAssertions: 0 };
    expect(countTypeSafetyInLine("const modes = ['a', 'b'] as const;")).toEqual(empty);
    expect(countTypeSafetyInLine("import { x as y } from './x';")).toEqual(empty);
    expect(countTypeSafetyInLine('const config = JSON.parse(text) as Config;')).toEqual(empty);
  });
});

describe('countTypeSafetyDeltaInDiff', () => {
  it('nets added against removed lines in TypeScript sources only', () => {
    const diff = [
      'diff --git a/src/user.ts b/src/user.ts',
      '--- a/src/user.ts',
      '+++ b/src/user.ts',
      '@@ -1,3 +1,3 @@',
      '-const user = data as any;',
      '+const user = data as User;',
      '+const name = user!.name;',
      ' export { user };',
      'diff --git a/README.md b/README.md',
      '--- a/README.md',
      '+++ b/README.md',
      '@@ -1 +1 @@',
      '+Use `value!.name` with care: any',
    ].join('\n');

    expect(countTypeSafetyDeltaInDiff(diff)).toEqual({
      anyUsages: -1,
      typeAssertions: 1,
      nonNullAssertions: 1,
    });
  });
});
