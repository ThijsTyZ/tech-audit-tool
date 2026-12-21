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

/** Characters after which a `/` starts a regular expression rather than a division. */
const regexPrecedingCharacters: ReadonlySet<string> = new Set([
  '(',
  ',',
  '=',
  ':',
  '[',
  '!',
  '&',
  '|',
  '?',
  '{',
  '}',
  ';',
  '+',
  '-',
  '*',
  '%',
  '~',
  '^',
]);
const regexPrecedingKeywords: ReadonlySet<string> = new Set([
  'return',
  'typeof',
  'case',
  'do',
  'else',
  'in',
  'of',
  'void',
  'yield',
  'await',
  'delete',
  'instanceof',
  'new',
  'throw',
]);

/**
 * Whether `code` ends in a postfix operator, a non-null assertion (`left!`) or an increment or
 * decrement (`left++`), which completes an operand, unlike the prefix `!` and `++`.
 */
function endsWithPostfixOperator(code: string): boolean {
  return /(?:[\w$)\]]!|[\w$)\]](?:\+\+|--))$/u.test(code);
}

/** Whether a `/` after the code extracted so far starts a regular-expression literal. */
export function startsRegularExpression(codeBefore: string): boolean {
  const trimmed = codeBefore.trimEnd();
  const previous = trimmed.at(-1);
  if (previous === undefined) return true;
  if (endsWithPostfixOperator(trimmed)) return false;
  if (regexPrecedingCharacters.has(previous)) return true;
  const previousWord = trimmed.split(/[^A-Za-z]/u).at(-1) ?? '';
  return regexPrecedingKeywords.has(previousWord);
}

/**
 * The index just past the regular-expression literal (body and flags) that opens at `start`,
 * or undefined when it is not closed on the line. Escapes and character classes are skipped,
 * so `/["/]/` ends at its last slash.
 */
export function findRegularExpressionEnd(line: string, start: number): number | undefined {
  let index = start + 1;
  let isInsideClass = false;
  while (index < line.length) {
    const character = line[index];
    if (character === '\\') {
      index += 2;
      continue;
    }
    if (character === '[') isInsideClass = true;
    else if (character === ']') isInsideClass = false;
    else if (character === '/' && !isInsideClass) {
      index += 1;
      while (/[a-z]/u.test(line[index] ?? '')) index += 1;
      return index;
    }
    index += 1;
  }
  return undefined;
}

/** The scan state of one line in `extractCode`. */
interface LineScan {
  readonly line: string;
  code: string;
  index: number;
  readonly modes: Array<ScanMode>;
  /** The open `{` count inside each template interpolation, innermost last. */
  readonly braceDepths: Array<number>;
}

/** Tracks the braces of a template interpolation; a `}` at depth 0 closes it. */
function trackInterpolationBrace(scan: LineScan, character: string): void {
  const depth = scan.braceDepths.at(-1) ?? 0;
  const lastIndex = scan.braceDepths.length - 1;
  if (character === '{') {
    scan.braceDepths[lastIndex] = depth + 1;
  } else if (character === '}' && depth === 0) {
    scan.modes.pop();
    scan.braceDepths.pop();
  } else if (character === '}') {
    scan.braceDepths[lastIndex] = depth - 1;
  }
}

/**
 * Scans one step of code (top level or inside an interpolation). Returns false when the rest
 * of the line is a comment.
 */
function scanCode(scan: LineScan, mode: ScanMode): boolean {
  const { line, index } = scan;
  const character = line[index] ?? '';
  const next = line[index + 1];
  if (character === '/' && next === '/') return false;
  if (character === '/' && next === '*') {
    const commentEnd = line.indexOf('*/', index + 2);
    if (commentEnd === -1) return false;
    scan.code += ' ';
    scan.index = commentEnd + 2;
    return true;
  }
  if (character === '/' && startsRegularExpression(scan.code)) {
    const regularExpressionEnd = findRegularExpressionEnd(line, index);
    if (regularExpressionEnd !== undefined) {
      // Its text is a pattern, not code: `/"/` opens no string, `/as any/` is no cast.
      scan.code += '/_/';
      scan.index = regularExpressionEnd;
      return true;
    }
  }
  if (isQuote(character)) {
    scan.modes.push(character);
  } else if (mode === 'interpolation') {
    trackInterpolationBrace(scan, character);
  }
  scan.code += character;
  scan.index += 1;
  return true;
}

/** Scans one step inside a string or template literal, keeping only quotes and `${`. */
function scanLiteral(scan: LineScan, quote: Quote): void {
  const character = scan.line[scan.index] ?? '';
  if (character === '\\') {
    scan.index += 2;
  } else if (character === quote) {
    scan.modes.pop();
    scan.code += character;
    scan.index += 1;
  } else if (quote === '`' && character === '$' && scan.line[scan.index + 1] === '{') {
    scan.modes.push('interpolation');
    scan.braceDepths.push(0);
    scan.code += '${';
    scan.index += 2;
  } else {
    scan.index += 1;
  }
}

/**
 * The executable code on one line: comments are removed, string literal contents blanked out
 * (`'as any'` becomes `''`) and regular-expression literals replaced by `/_/`, while template
 * interpolations are kept, so `${user!.name}` still counts. A comment or string that spans
 * lines is only recognised on the line it opens.
 */
export function extractCode(line: string): string {
  const scan: LineScan = { line, code: '', index: 0, modes: ['code'], braceDepths: [] };
  while (scan.index < line.length) {
    const mode = scan.modes.at(-1) ?? 'code';
    if (mode === 'code' || mode === 'interpolation') {
      if (!scanCode(scan, mode)) break;
    } else {
      scanLiteral(scan, mode);
    }
  }
  return scan.code;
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

function hasTypeScriptExtension(filePath: string): boolean {
  return typeScriptSourceExtensions.some((extension) => filePath.endsWith(extension));
}

const gitQuoteEscapes: Readonly<Record<string, number>> = {
  a: 7,
  b: 8,
  t: 9,
  n: 10,
  v: 11,
  f: 12,
  r: 13,
  '"': 34,
  '\\': 92,
};

/** Decodes a path git quoted C-style (`"b/caf\\303\\251.ts"` without the quotes): octal UTF-8 bytes and escapes. */
function decodeGitQuotedPath(quoted: string): string {
  const bytes: Array<number> = [];
  let index = 0;
  while (index < quoted.length) {
    const character = quoted[index] ?? '';
    if (character !== '\\') {
      bytes.push(...Buffer.from(character, 'utf8'));
      index += 1;
      continue;
    }
    const octal = /^[0-7]{3}/u.exec(quoted.slice(index + 1))?.[0];
    if (octal === undefined) {
      const escape = quoted[index + 1] ?? '';
      bytes.push(gitQuoteEscapes[escape] ?? escape.codePointAt(0) ?? 0);
      index += 2;
    } else {
      bytes.push(Number.parseInt(octal, 8));
      index += 4;
    }
  }
  return Buffer.from(bytes).toString('utf8');
}

/**
 * The post-image path of a `diff --git` header, relative to the git root, or undefined when it
 * cannot be read. Git quotes paths with special or non-ASCII characters.
 */
export function parseDiffHeaderPath(header: string): string | undefined {
  const quoted = / "b\/(?<path>(?:\\.|[^"\\])*)"$/u.exec(header)?.groups?.['path'];
  if (quoted !== undefined) return decodeGitQuotedPath(quoted);
  return /^diff --git (?:"a\/(?:\\.|[^"\\])*"|a\/.+?) b\/(?<path>.+)$/u.exec(header)?.groups?.[
    'path'
  ];
}

/** One file section of a unified diff: its path relative to the git root, and whether it is deleted. */
export interface DiffFile {
  readonly path: string;
  readonly isDeleted: boolean;
}

/**
 * The net change in `any`, type assertions and non-null assertions a unified diff makes to the
 * TypeScript sources: counts on added lines minus counts on removed lines. Positive values mean
 * the change makes the code less type-safe. Files with a TypeScript extension count when
 * `shouldCountFile` accepts them; by default when they are source files (no tests, vendor or
 * build output). Pass `createProjectDiffFileFilter` to judge them by their project path.
 */
export function countTypeSafetyDeltaInDiff(
  diffText: string,
  shouldCountFile: (file: DiffFile) => boolean = (file): boolean =>
    fileFilters.isSourceFile(path.normalize(file.path)),
): TypeSafetyCounts {
  let total = emptyTypeSafetyCounts;
  let currentPath: string | undefined;
  let isDeleted = false;
  let isCountedFile = false;
  let isInsideHunk = false;
  for (const line of diffText.split('\n')) {
    if (line.startsWith('diff --git ')) {
      // Every header starts a new file, even one whose path cannot be read (then not counted).
      currentPath = parseDiffHeaderPath(line);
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
          hasTypeScriptExtension(currentPath) && shouldCountFile({ path: currentPath, isDeleted });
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
 * the git root (the monorepo root for a workspace) and are judged by their path inside the
 * project, as the aspects do: a workspace at `packages/docs` is not a `docs` directory. A file
 * must be a source file (no tests, vendor or build output); one that still exists must also be
 * one of the project's audited files, and a deleted file, which `context.files` no longer
 * lists, must lie outside the project's sub-projects and the configured `ignore` globs.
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
    const nativeProjectPath = path.relative(context.projectRoot, path.resolve(gitRoot, file.path));
    const projectPath = toPosixPath(nativeProjectPath);
    if (projectPath === '' || projectPath.startsWith('../') || path.isAbsolute(projectPath)) {
      return false;
    }
    if (!fileFilters.isSourceFile(nativeProjectPath)) return false;
    if (!file.isDeleted) return auditedFiles.has(projectPath);
    return (
      !workspacePrefixes.some((prefix) => projectPath.startsWith(prefix)) &&
      !matchesAnyGlob(projectPath, ignoreGlobs)
    );
  };
}
