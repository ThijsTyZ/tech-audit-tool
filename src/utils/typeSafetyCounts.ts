import { type TypeSafetyCounts } from '../types';
import { fileFilters } from './fileFilters';

const typeScriptSourceExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.vue', '.svelte'];

export const emptyTypeSafetyCounts: TypeSafetyCounts = {
  anyUsages: 0,
  typeAssertions: 0,
  nonNullAssertions: 0,
};

/** Blanks out string literal contents so `': any'` or `'done!'` inside a string is not counted. */
function stripStringLiterals(line: string): string {
  return line.replaceAll(/(['"`])(?:\\.|(?!\1).)*\1/g, '$1$1');
}

/**
 * Counts the non-null assertions (`value!.name`, `items![0]`, `callback!()`) on one line of
 * code. A `!` directly after an identifier, `)` or `]` and followed by member access, a call,
 * an index, a separator, an `as` cast or the end of the line is an assertion; `!=` and `!==`
 * are not.
 */
export function countNonNullAssertions(line: string): number {
  const trimmed = line.trim();
  if (trimmed.startsWith('//') || trimmed.startsWith('*')) return 0;
  return [...stripStringLiterals(line).matchAll(/[\w)\]]!(?=[.[(),;]|\s+as\b|$)/gu)].length;
}

/**
 * Counts `any`, type assertions and non-null assertions on one line, the same way the
 * `typescript-types` and `typescript-casting` aspects do: one `: any` annotation per line, and
 * per line either a force cast (`as unknown as`), an `as any` cast or a regular assertion.
 */
export function countTypeSafetyInLine(line: string): TypeSafetyCounts {
  const trimmed = line.trim();
  if (trimmed === '' || trimmed.startsWith('//') || trimmed.startsWith('*')) {
    return emptyTypeSafetyCounts;
  }
  const code = stripStringLiterals(line);
  let anyUsages = /:\s*any\b/u.test(code) ? 1 : 0;
  let typeAssertions = 0;
  if (line.includes('as unknown as')) {
    typeAssertions = 1;
  } else if (/\bas\s+any\b/u.test(line)) {
    anyUsages += 1;
  } else {
    const castType = /\bas\s+([\w<>]+)/u.exec(line)?.[1];
    const isAssertion =
      castType !== undefined &&
      castType !== 'const' &&
      !line.includes('import') &&
      !line.includes('export') &&
      !line.includes('JSON.parse');
    typeAssertions = isAssertion ? 1 : 0;
  }
  return { anyUsages, typeAssertions, nonNullAssertions: countNonNullAssertions(line) };
}

function addCounts(
  total: TypeSafetyCounts,
  counts: TypeSafetyCounts,
  sign: 1 | -1,
): TypeSafetyCounts {
  return {
    anyUsages: total.anyUsages + sign * counts.anyUsages,
    typeAssertions: total.typeAssertions + sign * counts.typeAssertions,
    nonNullAssertions: total.nonNullAssertions + sign * counts.nonNullAssertions,
  };
}

function isTypeScriptSource(filePath: string): boolean {
  return (
    typeScriptSourceExtensions.some((extension) => filePath.endsWith(extension)) &&
    fileFilters.isSourceFile(filePath)
  );
}

/**
 * The net change in `any`, type assertions and non-null assertions a unified diff makes to the
 * TypeScript sources: counts on added lines minus counts on removed lines. Positive values mean
 * the change makes the code less type-safe.
 */
export function countTypeSafetyDeltaInDiff(diffText: string): TypeSafetyCounts {
  let total = emptyTypeSafetyCounts;
  let isCountedFile = false;
  let isInsideHunk = false;
  for (const line of diffText.split('\n')) {
    const header = /^diff --git a\/.+? b\/(?<path>.+)$/u.exec(line);
    if (header !== null) {
      isCountedFile = isTypeScriptSource(header.groups?.['path'] ?? '');
      isInsideHunk = false;
      continue;
    }
    if (line.startsWith('@@')) {
      isInsideHunk = true;
      continue;
    }
    if (!isCountedFile || !isInsideHunk) continue;
    if (line.startsWith('+')) {
      total = addCounts(total, countTypeSafetyInLine(line.slice(1)), 1);
    } else if (line.startsWith('-')) {
      total = addCounts(total, countTypeSafetyInLine(line.slice(1)), -1);
    }
  }
  return total;
}
