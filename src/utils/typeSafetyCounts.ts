import path from 'node:path';

import { type AuditContext, type TypeSafetyCounts } from '../types';
import { fileFilters } from './fileFilters';
import { globToRegExp, matchesAnyGlob } from './glob';

const typeScriptSourceExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.vue', '.svelte'];

export const emptyTypeSafetyCounts: TypeSafetyCounts = {
  anyUsages: 0,
  typeAssertions: 0,
  nonNullAssertions: 0,
};

type Quote = "'" | '"' | '`';
type ScanMode = 'code' | 'interpolation' | Quote;

const quotes: ReadonlySet<string> = new Set(["'", '"', '`']);

function isQuote(character: string): character is Quote {
  return quotes.has(character);
}

/**
 * The executable code on one line: comments are removed and string literal contents blanked
 * out (`'as any'` becomes `''`), while template interpolations are kept, so `${user!.name}`
 * still counts. A comment or string that spans lines is only recognised on the line it opens.
 */
export function extractCode(line: string): string {
  let code = '';
  const modes: Array<ScanMode> = ['code'];
  // The open `{` count inside each template interpolation, innermost last.
  const braceDepths: Array<number> = [];
  let index = 0;
  while (index < line.length) {
    const character = line[index] ?? '';
    const mode = modes.at(-1) ?? 'code';
    if (mode === 'code' || mode === 'interpolation') {
      const next = line[index + 1];
      if (character === '/' && next === '/') break;
      if (character === '/' && next === '*') {
        const commentEnd = line.indexOf('*/', index + 2);
        if (commentEnd === -1) break;
        code += ' ';
        index = commentEnd + 2;
        continue;
      }
      if (isQuote(character)) {
        modes.push(character);
      } else if (mode === 'interpolation' && character === '{') {
        braceDepths[braceDepths.length - 1] = (braceDepths.at(-1) ?? 0) + 1;
      } else if (mode === 'interpolation' && character === '}') {
        const depth = braceDepths.at(-1) ?? 0;
        if (depth === 0) {
          modes.pop();
          braceDepths.pop();
        } else {
          braceDepths[braceDepths.length - 1] = depth - 1;
        }
      }
      code += character;
      index += 1;
      continue;
    }
    if (character === '\\') {
      index += 2;
    } else if (character === mode) {
      modes.pop();
      code += character;
      index += 1;
    } else if (mode === '`' && character === '$' && line[index + 1] === '{') {
      modes.push('interpolation');
      braceDepths.push(0);
      code += '${';
      index += 2;
    } else {
      index += 1;
    }
  }
  return code;
}

function isCommentLine(trimmed: string): boolean {
  return trimmed.startsWith('//') || trimmed.startsWith('*');
}

/**
 * Counts the non-null assertions in already extracted code: a `!` directly after an
 * identifier, `)` or `]` and followed by an operator, punctuation, an `as`/`satisfies` cast or
 * the end of the line. `!=`, `!==` and definite assignments (`value!: string`) are not
 * assertions, and neither is `!` followed by a word (`Hello! world` in JSX text).
 */
function countNonNullAssertionsInCode(code: string): number {
  return [
    ...code.matchAll(
      /[\w)\]]!(?=[.[(),;}\]?+\-*/%&|^>]|\s+[.[(),;:}\]?+\-*/%&|^>]|\s+(?:as|satisfies)\b|\s*$)/gu,
    ),
  ].length;
}

/**
 * Counts the non-null assertions (`value!.name`, `items![0]`, `callback!()`, `value! + 1`) on
 * one line of code, ignoring comments and string literal text.
 */
export function countNonNullAssertions(line: string): number {
  if (isCommentLine(line.trim())) return 0;
  return countNonNullAssertionsInCode(extractCode(line));
}

/**
 * The kind of type assertion on one line of extracted code, the way the `typescript-casting`
 * aspect classifies it: a force cast (`as unknown as`), an `as any` cast, a regular assertion
 * (not `as const`, an import/export alias or a `JSON.parse` result), or none.
 */
export function classifyTypeAssertion(
  code: string,
):
  | { readonly kind: 'force' }
  | { readonly kind: 'any' }
  | { readonly kind: 'regular'; readonly castType: string }
  | undefined {
  if (code.includes('as unknown as')) return { kind: 'force' };
  if (/\bas\s+any\b/u.test(code)) return { kind: 'any' };
  const castType = /\bas\s+([\w<>]+)/u.exec(code)?.[1];
  const isAssertion =
    castType !== undefined &&
    castType !== 'const' &&
    !code.includes('import') &&
    !code.includes('export') &&
    !code.includes('JSON.parse');
  return isAssertion ? { kind: 'regular', castType } : undefined;
}

/**
 * Counts `any`, type assertions and non-null assertions on one line, the same way the
 * `typescript-types` and `typescript-casting` aspects do: one `: any` annotation per line, and
 * per line either a force cast (`as unknown as`), an `as any` cast or a regular assertion.
 */
export function countTypeSafetyInLine(line: string): TypeSafetyCounts {
  const trimmed = line.trim();
  if (trimmed === '' || isCommentLine(trimmed)) return emptyTypeSafetyCounts;
  const code = extractCode(line);
  const assertion = classifyTypeAssertion(code);
  return {
    anyUsages: (/:\s*any\b/u.test(code) ? 1 : 0) + (assertion?.kind === 'any' ? 1 : 0),
    typeAssertions: assertion?.kind === 'force' || assertion?.kind === 'regular' ? 1 : 0,
    nonNullAssertions: countNonNullAssertionsInCode(code),
  };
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

/** One file section of a unified diff: its path relative to the git root, and whether it is deleted. */
export interface DiffFile {
  readonly path: string;
  readonly isDeleted: boolean;
}

/**
 * The net change in `any`, type assertions and non-null assertions a unified diff makes to the
 * TypeScript sources: counts on added lines minus counts on removed lines. Positive values mean
 * the change makes the code less type-safe. `shouldCountFile` narrows the sources further, e.g.
 * to the audited project in a monorepo.
 */
export function countTypeSafetyDeltaInDiff(
  diffText: string,
  shouldCountFile: (file: DiffFile) => boolean = (): boolean => true,
): TypeSafetyCounts {
  let total = emptyTypeSafetyCounts;
  let currentPath: string | undefined;
  let isDeleted = false;
  let isCountedFile = false;
  let isInsideHunk = false;
  for (const line of diffText.split('\n')) {
    const header = /^diff --git a\/.+? b\/(?<path>.+)$/u.exec(line);
    if (header !== null) {
      currentPath = header.groups?.['path'] ?? '';
      isDeleted = false;
      isCountedFile = false;
      isInsideHunk = false;
      continue;
    }
    if (!isInsideHunk && line.startsWith('deleted file mode')) {
      isDeleted = true;
      continue;
    }
    if (line.startsWith('@@')) {
      // The file's first hunk: everything that decides whether it counts has been read.
      if (!isInsideHunk && currentPath !== undefined) {
        isCountedFile =
          isTypeScriptSource(currentPath) && shouldCountFile({ path: currentPath, isDeleted });
      }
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

function toPosixPath(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

/**
 * Limits a diff to the files the audited project's aspects scan. Diff paths are relative to
 * the git root (the monorepo root for a workspace). A file that still exists counts when it is
 * one of the project's audited files; a deleted file, which `context.files` no longer lists,
 * counts when it lies inside the project, outside its sub-projects and outside the configured
 * `ignore` globs.
 */
export function createProjectDiffFileFilter(
  context: Pick<
    AuditContext,
    'projectRoot' | 'monorepoRoot' | 'files' | 'workspacePaths' | 'config'
  >,
): (file: DiffFile) => boolean {
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const auditedFiles = new Set(context.files.map((file) => toPosixPath(path.normalize(file))));
  const workspacePrefixes = (context.workspacePaths ?? []).map(
    (workspacePath) => `${toPosixPath(path.normalize(workspacePath))}/`,
  );
  const ignoreGlobs = (context.config.ignore ?? []).map((pattern) => globToRegExp(pattern));
  return (file: DiffFile): boolean => {
    const projectPath = toPosixPath(
      path.relative(context.projectRoot, path.resolve(gitRoot, file.path)),
    );
    if (projectPath === '' || projectPath.startsWith('../') || path.isAbsolute(projectPath)) {
      return false;
    }
    if (!file.isDeleted) return auditedFiles.has(projectPath);
    return (
      !workspacePrefixes.some((prefix) => projectPath.startsWith(prefix)) &&
      !matchesAnyGlob(projectPath, ignoreGlobs)
    );
  };
}
