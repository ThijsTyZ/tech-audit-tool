import path from 'node:path';

import { fileFilters } from '../../utils/fileFilters';
import { findRegularExpressionEnd, startsRegularExpression } from '../../utils/typeSafetyCounts';

/** Where a project configures the HTTP response headers it sends. */
export type HeaderSourceKind =
  'next-config' | 'vercel' | 'netlify' | 'headers-file' | 'nginx' | 'helmet' | 'code';

/** One header a source sets. `value` is undefined when it is not a literal (or a default). */
export interface ConfiguredHeader {
  /** Lower-case header name, e.g. `content-security-policy`. */
  readonly name: string;
  readonly value: string | undefined;
  readonly filePath: string;
  /** The line of the value (or of the directive that governs scripts), else of the name. */
  readonly line: number | undefined;
  /** For a CSP written as separate directives (helmet): the line of each directive. */
  readonly directiveLines?: ReadonlyMap<string, number>;
  /** CSP directives whose sources are partly computed (a nonce callback, a variable). */
  readonly unknownDirectives?: ReadonlySet<string>;
  /** Other lines the value depends on, such as where a variable holding it is applied. */
  readonly relatedLines?: ReadonlyArray<number>;
}

/** What parsing needs to know about the project, such as its helmet version. */
export interface HeaderParseOptions {
  /** The major version of the project's helmet dependency; undefined means current. */
  readonly helmetMajor?: number | undefined;
}

/** A header that helmet would set by default but the configuration switches off. */
export interface DisabledHelmetHeader {
  readonly name: string;
  readonly option: string;
  readonly filePath: string;
  readonly line: number;
}

export interface HeaderSource {
  readonly kind: HeaderSourceKind;
  readonly filePath: string;
  readonly headers: ReadonlyArray<ConfiguredHeader>;
  readonly disabledHeaders: ReadonlyArray<DisabledHelmetHeader>;
}

export const contentSecurityPolicy = 'content-security-policy';
export const strictTransportSecurity = 'strict-transport-security';
export const xFrameOptions = 'x-frame-options';
export const referrerPolicy = 'referrer-policy';

const codeExtensions: ReadonlyArray<string> = [
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
];
const nextConfigPattern = /(?:^|\/)next\.config\.(?:js|mjs|cjs|ts|mts)$/u;
/** Server setup such as helmet registration often lives in a config directory. */
const includedConfigDirectories: ReadonlyArray<string> = ['config', 'configs'];
/** Directories whose configuration is test data, not what the project deploys. */
const testDirectories: ReadonlySet<string> = new Set([
  'test',
  'tests',
  '__tests__',
  'fixtures',
  '__fixtures__',
  '__mocks__',
  'e2e',
]);
/** Hosting configurations that stay a source even when they set no headers. */
const hostingKinds: ReadonlySet<HeaderSourceKind> = new Set(['vercel', 'netlify', 'headers-file']);

/** The headers helmet sets by default, keyed by the option that switches each one off. */
const helmetDefaultHeaders: ReadonlyArray<{
  readonly name: string;
  readonly options: ReadonlyArray<string>;
}> = [
  { name: contentSecurityPolicy, options: ['contentSecurityPolicy'] },
  { name: strictTransportSecurity, options: ['strictTransportSecurity', 'hsts'] },
  { name: xFrameOptions, options: ['xFrameOptions', 'frameguard'] },
  { name: referrerPolicy, options: ['referrerPolicy'] },
];

/** The CSP directives helmet sends unless `useDefaults: false`. */
const helmetDefaultDirectives: ReadonlyArray<readonly [string, string]> = [
  ['default-src', "'self'"],
  ['base-uri', "'self'"],
  ['font-src', "'self' https: data:"],
  ['form-action', "'self'"],
  ['frame-ancestors', "'self'"],
  ['img-src', "'self' data:"],
  ['object-src', "'none'"],
  ['script-src', "'self'"],
  ['script-src-attr', "'none'"],
  ['style-src', "'self' https: 'unsafe-inline'"],
  ['upgrade-insecure-requests', ''],
];

const simpleEscapes: Readonly<Record<string, string>> = {
  n: '\n',
  t: '\t',
  r: '\r',
  b: '\b',
  f: '\f',
  v: '\v',
  '0': '\0',
};

const quoteCharacters: ReadonlySet<string> = new Set(["'", '"', '`']);

function isQuote(character: string | undefined): boolean {
  return character !== undefined && quoteCharacters.has(character);
}

function lineAt(content: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < content.length; index += 1) {
    if (content[index] === '\n') line += 1;
  }
  return line;
}

/** The identifier (letters, digits, `_`, `$`, `-`) that `text` ends with. */
function trailingIdentifier(text: string): string {
  let start = text.length;
  while (start > 0 && /[\w$-]/u.test(text[start - 1] ?? '')) start -= 1;
  return text.slice(start);
}

function splitLines(content: string): ReadonlyArray<string> {
  return content.split(/\r?\n/u);
}

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

/** The kind of header configuration a file can hold, judged by its path alone. */
export function headerSourceKindOfPath(filePath: string): HeaderSourceKind | undefined {
  const posixPath = toPosix(filePath);
  const baseName = path.posix.basename(posixPath);
  const directories = posixPath.split('/').slice(0, -1);
  if (directories.some((directory) => testDirectories.has(directory.toLowerCase()))) {
    return undefined;
  }
  if (nextConfigPattern.test(posixPath)) return 'next-config';
  if (baseName === 'vercel.json') return 'vercel';
  if (baseName === 'netlify.toml') return 'netlify';
  if (baseName === '_headers') return 'headers-file';
  if (baseName.endsWith('.conf')) return 'nginx';
  if (
    codeExtensions.some((extension) => baseName.endsWith(extension)) &&
    fileFilters.isSourceFile(filePath, includedConfigDirectories)
  ) {
    return 'code';
  }
  return undefined;
}

/** Stands in for a template interpolation in `StringLiteral.textWithPlaceholders`. */
const dynamicPlaceholder = '\u0000';

interface StringLiteral {
  /** The unescaped text; undefined for a template literal with an interpolation. */
  readonly value: string | undefined;
  /** The unescaped text with each interpolation replaced by `dynamicPlaceholder`. */
  readonly textWithPlaceholders: string;
  readonly start: number;
  /** The offset just past the closing quote. */
  readonly end: number;
}

/** A JavaScript escape sequence at `index` (the backslash): its text and length. */
function readEscape(content: string, index: number): { text: string; length: number } {
  const next = content[index + 1] ?? '';
  if (next === '\n') return { text: '', length: 2 };
  if (next === '\r') return { text: '', length: content[index + 2] === '\n' ? 3 : 2 };
  const simple = simpleEscapes[next];
  if (simple !== undefined) return { text: simple, length: 2 };
  const hex = /^x(?<code>[\da-f]{2})|^u(?<code4>[\da-f]{4})|^u\{(?<codePoint>[\da-f]+)\}/iu.exec(
    content.slice(index + 1, index + 12),
  );
  const code = hex?.groups?.['code'] ?? hex?.groups?.['code4'] ?? hex?.groups?.['codePoint'];
  if (hex !== null && code !== undefined) {
    return { text: String.fromCodePoint(Number.parseInt(code, 16)), length: 1 + hex[0].length };
  }
  return { text: next, length: 2 };
}

/** The offset just past the quote that closes the plain string opened at `start`. */
function skipQuoted(content: string, start: number): number {
  const quote = content[start];
  let index = start + 1;
  while (index < content.length && content[index] !== quote) {
    index += content[index] === '\\' ? 2 : 1;
  }
  return index + 1;
}

/**
 * The offset just past the `}` that closes a template interpolation opened before `start`.
 * Strings inside it are skipped as plain quoted text.
 */
function skipInterpolation(content: string, start: number): number {
  let depth = 1;
  let index = start;
  while (index < content.length && depth > 0) {
    const character = content[index];
    if (isQuote(character)) {
      index = skipQuoted(content, index);
      continue;
    }
    if (character === '{') depth += 1;
    if (character === '}') depth -= 1;
    index += 1;
  }
  return index;
}

/** The JavaScript string or template literal whose opening quote is at `start`. */
function readStringLiteral(content: string, start: number): StringLiteral | undefined {
  const quote = content[start];
  if (quote === undefined || !isQuote(quote)) return undefined;
  let text = '';
  let isConstant = true;
  let index = start + 1;
  while (index < content.length) {
    const character = content[index];
    if (character === '\\') {
      const escape = readEscape(content, index);
      text += escape.text;
      index += escape.length;
      continue;
    }
    if (character === quote) {
      return {
        value: isConstant ? text : undefined,
        textWithPlaceholders: text,
        start,
        end: index + 1,
      };
    }
    // A template literal with an interpolation is not a constant.
    if (quote === '`' && character === '$' && content[index + 1] === '{') {
      isConstant = false;
      text += dynamicPlaceholder;
      index = skipInterpolation(content, index + 2);
      continue;
    }
    text += character ?? '';
    index += 1;
  }
  return undefined;
}

function lineCommentEnd(content: string, start: number): number {
  const newline = content.indexOf('\n', start);
  return newline === -1 ? content.length : newline;
}

function blockCommentEnd(content: string, start: number): number {
  const close = content.indexOf('*/', start + 2);
  return close === -1 ? content.length : close + 2;
}

/** Code with its comments blanked, and the ranges of its string and template literals. */
interface BlankedCode {
  readonly code: string;
  /** String, template and regular-expression literals, in source order. */
  readonly literalRanges: ReadonlyArray<readonly [number, number]>;
}

/** How much preceding code `startsRegularExpression` needs to judge a slash. */
const regexContextLength = 64;

/**
 * `content` with every comment replaced by spaces (newlines kept, one space per UTF-16 unit),
 * so offsets stay valid. A slash is judged against a short, whitespace-collapsed tail of the
 * preceding code, which keeps the scan linear.
 */
function blankComments(content: string): BlankedCode {
  const parts: Array<string> = [];
  const literalRanges: Array<readonly [number, number]> = [];
  let recent = '';
  const note = (text: string): void => {
    const isWhitespace = text.trim() === '';
    if (isWhitespace && (recent === '' || recent.endsWith(' '))) return;
    recent = `${recent}${isWhitespace ? ' ' : text}`.slice(-regexContextLength);
  };
  const keep = (text: string): void => {
    parts.push(text);
    note(text);
  };
  let index = 0;
  while (index < content.length) {
    const character = content[index] ?? '';
    const next = content[index + 1];
    if (isQuote(character)) {
      const end = readStringLiteral(content, index)?.end ?? content.length;
      literalRanges.push([index, end]);
      keep(content.slice(index, end));
      index = end;
    } else if (character === '/' && (next === '/' || next === '*')) {
      const end = next === '/' ? lineCommentEnd(content, index) : blockCommentEnd(content, index);
      const comment = content.slice(index, end);
      parts.push(comment.replaceAll(/[^\n]/gu, (match) => ' '.repeat(match.length)));
      note(' ');
      index = end;
    } else if (character === '/' && startsRegularExpression(recent)) {
      // A regular-expression literal is kept whole, so quotes inside it are not strings.
      const line = content.slice(index, lineCommentEnd(content, index));
      const end = index + (findRegularExpressionEnd(line, 0) ?? 1);
      literalRanges.push([index, end]);
      keep(content.slice(index, end));
      index = end;
    } else {
      keep(character);
      index += 1;
    }
  }
  return { code: parts.join(''), literalRanges };
}

/**
 * The offset of the `{` that opens the object enclosing `offset`, skipping balanced braces
 * and every brace inside a string or regular-expression literal; -1 when there is none.
 */
function findEnclosingBrace(blanked: BlankedCode, offset: number): number {
  const { code, literalRanges } = blanked;
  let rangeIndex = literalRanges.length - 1;
  let depth = 0;
  let index = offset - 1;
  while (index >= 0) {
    while (rangeIndex >= 0 && (literalRanges[rangeIndex]?.[0] ?? 0) > index) rangeIndex -= 1;
    const range = literalRanges[rangeIndex];
    if (range !== undefined && index < range[1]) {
      index = range[0] - 1;
      continue;
    }
    const character = code[index];
    if (character === '}') depth += 1;
    if (character === '{') {
      if (depth === 0) return index;
      depth -= 1;
    }
    index -= 1;
  }
  return -1;
}

/** Whether `offset` lies inside a string, template or regular-expression literal. */
function isInsideString(blanked: BlankedCode, offset: number): boolean {
  return blanked.literalRanges.some(([start, end]) => offset > start && offset < end);
}

/** The top-level comma-separated elements of an array, object or argument list body. */
function splitTopLevel(text: string): ReadonlyArray<string> {
  const parts: Array<string> = [];
  let depth = 0;
  let partStart = 0;
  let index = 0;
  while (index < text.length) {
    const character = text[index] ?? '';
    if (isQuote(character)) {
      index = skipQuoted(text, index);
      continue;
    }
    if ('([{'.includes(character)) depth += 1;
    else if (')]}'.includes(character)) depth -= 1;
    else if (character === ',' && depth === 0) {
      parts.push(text.slice(partStart, index));
      partStart = index + 1;
    }
    index += 1;
  }
  parts.push(text.slice(partStart));
  return parts.map((part) => part.trim()).filter((part) => part !== '');
}

/** Recently masked files; a file's header values are resolved one after another. */
const maskedLiteralCache = new Map<string, string>();

/**
 * `code` with the inside of every string, template and regular-expression literal replaced by
 * spaces (delimiters and offsets kept), so text in a literal never looks like a declaration
 * or an assignment.
 */
function maskLiterals(code: string): string {
  const cached = maskedLiteralCache.get(code);
  if (cached !== undefined) return cached;
  const parts: Array<string> = [];
  let index = 0;
  for (const [start, end] of blankComments(code).literalRanges) {
    const innerEnd = Math.max(start + 1, end - 1);
    parts.push(
      code.slice(index, start + 1),
      ' '.repeat(innerEnd - start - 1),
      code.slice(innerEnd, end),
    );
    index = end;
  }
  parts.push(code.slice(index));
  const masked = parts.join('');
  if (maskedLiteralCache.size >= 8) maskedLiteralCache.clear();
  maskedLiteralCache.set(code, masked);
  return masked;
}

/** A policy-preserving method call on a header value, and the offset just past it. */
interface ValueTransform {
  readonly apply: (value: string) => string;
  readonly end: number;
}

const identityTransform = (value: string): string => value;

function skipWhitespace(code: string, start: number): number {
  let index = start;
  while (index < code.length && /\s/u.test(code[index] ?? '')) index += 1;
  return index;
}

/** A whitespace escape (`\\s`, `\\n`, `\\r`, `\\t`), a space or a tab. */
const whitespaceAtom = String.raw`(?:\\[nrst]| |\t)`;
const whitespacePattern = new RegExp(
  String.raw`^(?:${whitespaceAtom}|\[${whitespaceAtom}+\])(?:[+*?]|\{\d{1,3}(?:,\d{0,3})?\})?$`,
  'u',
);

/** Whether a regex body is one whitespace atom or bracket set, with at most one quantifier (no ReDoS). */
function isWhitespacePattern(body: string): boolean {
  return whitespacePattern.test(body);
}

/** The whitespace-only search argument (a regex or string literal) of a `.replace` call. */
function readWhitespaceSearch(
  code: string,
  start: number,
): { pattern: RegExp | string; end: number } | undefined {
  if (code[start] === '/') {
    const line = code.slice(start, lineCommentEnd(code, start));
    const length = findRegularExpressionEnd(line, 0);
    if (length === undefined) return undefined;
    const literal = line.slice(0, length);
    const closingSlash = literal.lastIndexOf('/');
    const body = literal.slice(1, closingSlash);
    const flags = literal.slice(closingSlash + 1);
    if (!isWhitespacePattern(body) || !/^[gimsuy]*$/u.test(flags)) return undefined;
    return { pattern: new RegExp(body, flags), end: start + length };
  }
  const literal = readStringLiteral(code, start);
  if (literal?.value === undefined || literal.value === '' || literal.value.trim() !== '') {
    return undefined;
  }
  return { pattern: literal.value, end: literal.end };
}

/** A `.replace(whitespace, whitespace)` / `.replaceAll(...)` call opened just before `start`. */
function readWhitespaceReplacement(
  code: string,
  start: number,
  isReplaceAll: boolean,
): ValueTransform | undefined {
  const search = readWhitespaceSearch(code, skipWhitespace(code, start));
  if (search === undefined) return undefined;
  const comma = skipWhitespace(code, search.end);
  if (code[comma] !== ',') return undefined;
  const replacement = readStringLiteral(code, skipWhitespace(code, comma + 1));
  if (replacement?.value?.trim() !== '') return undefined;
  const close = skipWhitespace(code, replacement.end);
  if (code[close] !== ')') return undefined;
  const { pattern } = search;
  if (isReplaceAll && pattern instanceof RegExp && !pattern.global) return undefined;
  const text = replacement.value;
  return {
    apply: (value) =>
      isReplaceAll ? value.replaceAll(pattern, text) : value.replace(pattern, text),
    end: close + 1,
  };
}

/**
 * The `.trim()` and whitespace-only `.replace(...)` calls after the operand ending at `end`:
 * they only reformat a policy, so its directives stay known. Any other call is not one.
 */
function readPolicyPreservingCalls(code: string, end: number): ValueTransform {
  let apply = identityTransform;
  let index = end;
  for (;;) {
    const call = /^\s*\.(?<method>trim|replace|replaceAll)\(/u.exec(code.slice(index, index + 40));
    const method = call?.groups?.['method'];
    if (call === null || method === undefined) return { apply, end: index };
    const argumentsStart = index + call[0].length;
    let step: ValueTransform | undefined;
    if (method === 'trim') {
      const close = skipWhitespace(code, argumentsStart);
      step =
        code[close] === ')'
          ? { apply: (value): string => value.trim(), end: close + 1 }
          : undefined;
    } else {
      step = readWhitespaceReplacement(code, argumentsStart, method === 'replaceAll');
    }
    if (step === undefined) return { apply, end: index };
    const previous = apply;
    const next = step.apply;
    apply = (value): string => next(previous(value));
    index = step.end;
  }
}

/**
 * Whether the expression ends after the operand ending at `end`: a delimiter, or a line break
 * before a new statement (automatic semicolon insertion). A concatenation, a call or any
 * other continuation does not end it.
 */
function endsExpression(code: string, end: number): boolean {
  const rest = code.slice(end);
  const trimmed = rest.trimStart();
  if (trimmed === '' || /^[,;)}\]]/u.test(trimmed)) return true;
  const hasLineBreak = /^[ \t]*\r?\n/u.test(rest);
  return hasLineBreak && !/^[-+*/%.?:&|^[(`<>=!]/u.test(trimmed);
}

/** The value of a literal expression; `partialValue` keeps placeholders for interpolations. */
interface LiteralExpression {
  readonly value: string | undefined;
  readonly partialValue: string | undefined;
  /** The offset just past the expression. */
  readonly end: number;
}

/** A string literal followed by policy-preserving calls only, with the resulting value. */
function readLiteralExpression(code: string, start: number): LiteralExpression | undefined {
  const literal = readStringLiteral(code, start);
  if (literal === undefined) return undefined;
  const calls = readPolicyPreservingCalls(code, literal.end);
  if (!endsExpression(code, calls.end)) {
    return { value: undefined, partialValue: undefined, end: calls.end };
  }
  return literal.value === undefined
    ? { value: undefined, partialValue: calls.apply(literal.textWithPlaceholders), end: calls.end }
    : { value: calls.apply(literal.value), partialValue: undefined, end: calls.end };
}

/**
 * Whether `name` is assigned anywhere but its initializer (whose `=` is at `initializerEquals`),
 * or, with `isObject`, has a (nested) property assigned or is passed to `Object.assign`.
 */
function isAssignedElsewhere(
  code: string,
  name: string,
  initializerEquals: number,
  isObject = false,
): boolean {
  const escapedName = name.replaceAll('$', String.raw`\$`);
  const executableCode = maskLiterals(code);
  const assignment = new RegExp(String.raw`(?<![\w$.])${escapedName}\s*\+?=(?![=>])`, 'gu');
  const isReassigned = [...executableCode.matchAll(assignment)].some(
    (match) => match.index + match[0].length - 1 !== initializerEquals,
  );
  if (isReassigned || !isObject) return isReassigned;
  return new RegExp(
    String.raw`(?<![\w$.])${escapedName}(?:\.[\w$]+|\[[^\]]*\])+\s*=(?![=>])|Object\.assign\(\s*${escapedName}\b`,
    'u',
  ).test(executableCode);
}

/**
 * The value the only `const`/`let`/`var` binding named `name` is initialized with (a
 * `: string` annotation allowed), with the span of its literal. A name declared more than
 * once (possibly in different scopes) or assigned again later is ambiguous and left unknown;
 * text inside literals is neither.
 */
function resolveBinding(
  code: string,
  name: string,
): (LiteralExpression & { readonly start: number }) | undefined {
  const escapedName = name.replaceAll('$', String.raw`\$`);
  const declarations = [
    ...maskLiterals(code).matchAll(
      new RegExp(String.raw`\b(?:const|let|var)\s+${escapedName}\b(?:\s*:\s*string\b)?`, 'gu'),
    ),
  ];
  const declaration = declarations[0];
  if (declaration === undefined || declarations.length > 1) return undefined;
  const equals = skipWhitespace(code, declaration.index + declaration[0].length);
  if (code[equals] !== '=' || code[equals + 1] === '=') return undefined;
  if (isAssignedElsewhere(code, name, equals)) return undefined;
  const literalStart = skipWhitespace(code, equals + 1);
  const expression = readLiteralExpression(code, literalStart);
  if (expression?.value === undefined && expression?.partialValue === undefined) return undefined;
  return { ...expression, start: literalStart };
}

/** A header value: its text if known, the span of that text, and where it is applied. */
interface HeaderValue {
  readonly value: string | undefined;
  /** The text with placeholders for template interpolations, when it is not constant. */
  readonly partialValue?: string;
  readonly offset: number | undefined;
  /** The offset just past the value's expression. */
  readonly end?: number;
  /** For a value held in a variable: the offset where the variable is used. */
  readonly usageOffset?: number;
}

/**
 * The header value written at `offset`: a complete string literal, or a variable bound to one,
 * optionally reformatted by `.trim()` or a whitespace-only `.replace(...)`. Any other
 * expression, such as a concatenation, a function call or a conditional, is left unknown
 * rather than read as a partial policy.
 */
function readHeaderValue(code: string, offset: number): HeaderValue {
  const literal = readLiteralExpression(code, offset);
  if (literal !== undefined) {
    return {
      value: literal.value,
      ...(literal.partialValue === undefined ? {} : { partialValue: literal.partialValue }),
      offset,
      end: literal.end,
    };
  }
  const identifier = /^[A-Za-z_$][\w$]*/u.exec(code.slice(offset, offset + 200))?.[0];
  if (identifier === undefined) return { value: undefined, offset: undefined };
  const calls = readPolicyPreservingCalls(code, offset + identifier.length);
  if (!endsExpression(code, calls.end)) return { value: undefined, offset: undefined };
  const bound = resolveBinding(code, identifier);
  if (bound === undefined) return { value: undefined, offset: undefined };
  return {
    value: bound.value === undefined ? undefined : calls.apply(bound.value),
    ...(bound.partialValue === undefined ? {} : { partialValue: calls.apply(bound.partialValue) }),
    offset: bound.start,
    end: bound.end,
    usageOffset: offset,
  };
}

function lineRange(firstLine: number, lastLine: number): Array<number> {
  return Array.from({ length: lastLine - firstLine + 1 }, (_, index) => firstLine + index);
}

/** Every line a value spans, plus the line where a variable holding it is applied. */
function relatedLinesOf(
  content: string,
  value: HeaderValue,
  nameOffset: number,
): Pick<ConfiguredHeader, 'relatedLines'> {
  const lines =
    value.offset === undefined || value.end === undefined
      ? []
      : lineRange(lineAt(content, value.offset), lineAt(content, value.end));
  if (value.usageOffset !== undefined) lines.push(lineAt(content, value.usageOffset));
  lines.push(lineAt(content, nameOffset));
  return { relatedLines: lines };
}

/** A nonce or hash source with a computed value, such as `'nonce-${nonce}'`. */
const computedNoncePattern = /^'(?<kind>nonce|sha256|sha384|sha512)-[^']*'$/iu;

/**
 * A CSP whose template interpolations sit inside source lists, such as `'nonce-${nonce}'`,
 * with each computed source kept by the shape it can take: a computed nonce or hash becomes
 * a well-formed one, a computed host such as `https://${cdn}` is dropped (it cannot
 * neutralize anything), and a source that is an interpolation as a whole could be anything,
 * so its directive is marked unknown. Undefined when an interpolation could be a directive
 * name or a whole directive.
 */
function readPartialPolicy(
  partialValue: string,
): { value: string; unknownDirectives: ReadonlySet<string> } | undefined {
  const unknownDirectives = new Set<string>();
  const directives: Array<string> = [];
  const seenNames = new Set<string>();
  for (const part of partialValue.split(';')) {
    const tokens = part.trim().split(/\s+/u);
    const [name, ...sources] = tokens;
    if (name === undefined || name.includes(dynamicPlaceholder)) return undefined;
    // Browsers ignore a repeated directive, and so does its uncertainty.
    if (name !== '' && seenNames.has(name.toLowerCase())) continue;
    seenNames.add(name.toLowerCase());
    const known: Array<string> = [name];
    for (const source of sources) {
      const nonceKind = computedNoncePattern.exec(source)?.groups?.['kind'];
      if (!source.includes(dynamicPlaceholder)) known.push(source);
      else if (nonceKind !== undefined) known.push(`'${nonceKind}-computed'`);
      else if (source.replace(/^'/u, '').startsWith(dynamicPlaceholder)) {
        unknownDirectives.add(name.toLowerCase());
      }
    }
    directives.push(known.join(' '));
  }
  return { value: directives.join('; '), unknownDirectives };
}

/** A header read from code, with a partially known CSP kept per directive. */
function toConfiguredHeader(
  name: string,
  filePath: string,
  content: string,
  value: HeaderValue,
  fallbackOffset: number,
): ConfiguredHeader {
  const partial =
    name === contentSecurityPolicy && value.value === undefined && value.partialValue !== undefined
      ? readPartialPolicy(value.partialValue)
      : undefined;
  return {
    name,
    value: partial?.value ?? value.value,
    filePath,
    line: lineAt(content, value.offset ?? fallbackOffset),
    // The name counts too: renaming a report-only policy into an enforced one applies it.
    ...relatedLinesOf(content, value, fallbackOffset),
    ...(partial === undefined ? {} : { unknownDirectives: partial.unknownDirectives }),
  };
}

/** The offset of the `close` that matches the `open` just before `start`, skipping strings. */
function findClosing(code: string, start: number, open: string, close: string): number {
  let depth = 0;
  let index = start;
  while (index < code.length) {
    const character = code[index];
    if (isQuote(character)) {
      index = readStringLiteral(code, index)?.end ?? code.length;
      continue;
    }
    if (character === open) depth += 1;
    if (character === close) {
      if (depth === 0) return index;
      depth -= 1;
    }
    index += 1;
  }
  return code.length;
}

/**
 * Header entries in a Next.js config: the `{ key, value }` objects (in either order) returned
 * from its headers function, outside comments. A CSP value held in a variable is read from
 * the CSP literal assigned in the file.
 */
/** A property key in an object literal, bare or quoted, followed by its colon. */
function propertyKeyPattern(name: string): string {
  return String.raw`(?<![\w$'"])(?:${name}|'${name}'|"${name}")\s*:\s*`;
}

const nextHeaderKeyPattern = new RegExp(
  String.raw`${propertyKeyPattern('key')}(?<quote>['"\x60])(?<name>[\w-]+)\k<quote>`,
  'gu',
);
const nextConditionTypePattern = new RegExp(propertyKeyPattern('type'), 'u');
const nextValuePattern = new RegExp(propertyKeyPattern('value'), 'u');

/**
 * A Next.js `headers` handler: `async headers() {`, `headers: async () =>` or `headers: function`.
 * Next.js only calls a function there, so header entries in a config without one are never
 * sent (a route's own `headers: [` list is not a handler).
 */
const nextHeadersHandlerPattern = new RegExp(
  String.raw`(?<![\w$.'"])headers\s*\(|${propertyKeyPattern('headers')}(?:async\b|function\b|\()`,
  'gu',
);

function parseNextConfig(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const blanked = blankComments(content);
  const { code } = blanked;
  const headers: Array<ConfiguredHeader> = [];
  const hasHeadersHandler = [...code.matchAll(nextHeadersHandlerPattern)].some(
    (match) => !isInsideString(blanked, match.index),
  );
  if (!hasHeadersHandler) return headers;
  for (const match of code.matchAll(nextHeaderKeyPattern)) {
    if (isInsideString(blanked, match.index)) continue;
    const name = (match.groups?.['name'] ?? '').toLowerCase();
    const objectStart = findEnclosingBrace(blanked, match.index) + 1;
    const objectEnd = findClosing(code, objectStart, '{', '}');
    const objectText = code.slice(objectStart, objectEnd);
    // `has`/`missing` conditions of redirects and rewrites match request headers.
    if (nextConditionTypePattern.test(objectText)) continue;
    const valueMatch = nextValuePattern.exec(objectText);
    const value: HeaderValue =
      valueMatch === null
        ? { value: undefined, offset: undefined }
        : readHeaderValue(code, objectStart + valueMatch.index + valueMatch[0].length);
    headers.push(toConfiguredHeader(name, filePath, content, value, match.index));
  }
  return headers;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The records of an array property, ignoring anything of another shape. */
function recordsOf(value: unknown): ReadonlyArray<Readonly<Record<string, unknown>>> {
  return Array.isArray(value) ? value.filter((entry) => isRecord(entry)) : [];
}

/**
 * Finds the line of each successive occurrence of a JSON text, so entries with the same name
 * or value are each located at their own position rather than at the first one.
 */
function createTextLocator(content: string): (text: string) => number | undefined {
  const nextSearchStart = new Map<string, number>();
  return (text) => {
    const offset = content.indexOf(text, nextSearchStart.get(text) ?? 0);
    if (offset === -1) return undefined;
    nextSearchStart.set(text, offset + text.length);
    return lineAt(content, offset);
  };
}

/** `headers[].headers[]` entries and the legacy `routes[].headers` objects of `vercel.json`. */
function parseVercelConfig(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  let config: unknown;
  try {
    config = JSON.parse(content);
  } catch {
    return [];
  }
  // Valid JSON of another shape is skipped rather than failing the aspect.
  if (!isRecord(config)) return [];
  const pairs: Array<[string, unknown]> = [];
  for (const rule of recordsOf(config['headers'])) {
    for (const entry of recordsOf(rule['headers'])) {
      if (typeof entry['key'] === 'string') pairs.push([entry['key'], entry['value']]);
    }
  }
  for (const route of recordsOf(config['routes'])) {
    const routeHeaders = route['headers'];
    if (isRecord(routeHeaders)) pairs.push(...Object.entries(routeHeaders));
  }
  const locate = createTextLocator(content);
  return pairs.map(([name, value]) => {
    const stringValue = typeof value === 'string' ? value : undefined;
    const nameLine = locate(JSON.stringify(name));
    const valueLine = stringValue === undefined ? undefined : locate(JSON.stringify(stringValue));
    return { name: name.toLowerCase(), value: stringValue, filePath, line: valueLine ?? nameLine };
  });
}

/** A TOML string value starting `rest` (basic, literal or multi-line), or undefined. */
function readTomlString(
  lines: ReadonlyArray<string>,
  lineIndex: number,
  rest: string,
): { value: string; lastLine: number } | undefined {
  const delimiter = ['"""', "'''"].find((candidate) => rest.startsWith(candidate));
  if (delimiter !== undefined) {
    const parts: Array<string> = [];
    let current = rest.slice(3);
    for (let index = lineIndex; index < lines.length; index += 1) {
      const closing = current.indexOf(delimiter);
      if (closing !== -1) {
        parts.push(current.slice(0, closing));
        return { value: parts.join('\n').trim(), lastLine: index };
      }
      parts.push(current);
      current = lines[index + 1] ?? '';
    }
    return undefined;
  }
  if (rest.startsWith("'")) {
    const closing = rest.indexOf("'", 1);
    return closing === -1 ? undefined : { value: rest.slice(1, closing), lastLine: lineIndex };
  }
  const literal = readStringLiteral(rest, 0);
  return rest.startsWith('"') && literal?.value !== undefined
    ? { value: literal.value, lastLine: lineIndex }
    : undefined;
}

/** The name/value entries inside the headers.values tables of a netlify.toml. */
function parseNetlifyToml(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const headers: Array<ConfiguredHeader> = [];
  const lines = splitLines(content);
  let isInsideValues = false;
  let index = 0;
  while (index < lines.length) {
    const line = (lines[index] ?? '').trim();
    const lineIndex = index;
    index += 1;
    if (line.startsWith('[')) {
      isInsideValues = /^\[\s*headers\.values\s*\]/u.test(line);
      continue;
    }
    const separator = line.indexOf('=');
    if (!isInsideValues || separator === -1) continue;
    const key = /^"(?<name>[^"]+)"$|^'(?<quotedName>[^']+)'$|^(?<bareName>[\w-]+)$/u.exec(
      line.slice(0, separator).trim(),
    )?.groups;
    if (key === undefined) continue;
    const name = key['name'] ?? key['quotedName'] ?? key['bareName'] ?? '';
    const value = readTomlString(lines, lineIndex, line.slice(separator + 1).trimStart());
    headers.push({
      name: name.toLowerCase(),
      value: value?.value,
      filePath,
      line: lineIndex + 1,
      ...(value === undefined
        ? {}
        : { relatedLines: lineRange(lineIndex + 1, value.lastLine + 1) }),
    });
    if (value !== undefined) index = value.lastLine + 1;
  }
  return headers;
}

/** Indented `Name: value` lines under a path in a Netlify / Cloudflare Pages `_headers` file. */
function parseHeadersFile(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const headers: Array<ConfiguredHeader> = [];
  for (const [index, line] of splitLines(content).entries()) {
    const entry = /^\s+(?<name>[\w-]+):(?<value>.*)$/u.exec(line);
    if (entry?.groups === undefined) continue;
    headers.push({
      name: (entry.groups['name'] ?? '').toLowerCase(),
      value: (entry.groups['value'] ?? '').trim(),
      filePath,
      line: index + 1,
    });
  }
  return headers;
}

/**
 * The value of an nginx `add_header`, unquoted; undefined when it uses a variable or a quoted
 * value continues past the line, since neither is a literal that can be analyzed.
 */
function nginxLiteralValue(rawValue: string): string | undefined {
  const quote = rawValue[0];
  const isQuoted = quote === '"' || quote === "'";
  if (isQuoted && (rawValue.length < 2 || !rawValue.endsWith(quote))) return undefined;
  const value = isQuoted ? rawValue.slice(1, -1) : rawValue;
  return value.includes('$') ? undefined : value;
}

/** An nginx line without its `#` comment; a `#` inside a quoted value is kept. */
function stripNginxComment(line: string): string {
  let quote: string | undefined;
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index];
    if (quote === undefined && character === '#') return line.slice(0, index);
    if (character === quote) quote = undefined;
    else if (quote === undefined && (character === '"' || character === "'")) quote = character;
  }
  return line;
}

/** The add_header directives of an nginx config. */
function parseNginxConfig(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const headers: Array<ConfiguredHeader> = [];
  for (const [index, line] of splitLines(content).entries()) {
    const code = stripNginxComment(line);
    // A line can hold several directives: `add_header A x; add_header B y;`.
    for (const directive of code.matchAll(
      /\badd_header\s+(?<name>[\w-]+)\s+(?<value>"[^"]*"|'[^']*'|["'].*|[^\s;]+)/gu,
    )) {
      headers.push({
        name: (directive.groups?.['name'] ?? '').toLowerCase(),
        value: nginxLiteralValue((directive.groups?.['value'] ?? '').trim()),
        filePath,
        line: index + 1,
      });
    }
  }
  return headers;
}

function toKebabCase(name: string): string {
  return name.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
}

/** The text of a helmet call's arguments, with its offset in the file. */
interface HelmetCall {
  readonly start: number;
  readonly text: string;
  /** For options read from a variable: the offset of the call that applies them. */
  readonly usageOffset?: number;
}

const helmetModulePattern = String.raw`['"](?:helmet|@fastify\/helmet)['"]`;

/** The local name of `default as name`, `helmet` or `helmet as name` in a named-import list. */
function helmetNamedImport(namedImports: string): string | undefined {
  for (const specifier of namedImports.split(',')) {
    const [imported, keyword, local] = specifier.split(/\s/u).filter((part) => part !== '');
    const alias = keyword === 'as' ? local : undefined;
    if (imported === 'default' && alias !== undefined) return alias;
    if (imported === 'helmet') return alias ?? imported;
  }
  return undefined;
}

/**
 * The local names helmet is imported or required as: a default import, `{ default as name }`,
 * or the named `{ helmet }` / `{ helmet as name }`.
 */
function findHelmetBindings(blanked: BlankedCode): ReadonlyArray<string> {
  const { code } = blanked;
  const imports = [...code.matchAll(new RegExp(String.raw`\bfrom\s+${helmetModulePattern}`, 'gu'))]
    .filter((match) => !isInsideString(blanked, match.index))
    .map((match) => {
      const statement = code.slice(code.lastIndexOf('import', match.index), match.index);
      if (/^import\s+type\b/u.test(statement)) return undefined;
      const defaultName = /^import\s+(?<name>[A-Za-z_$][\w$]*)/u.exec(statement)?.groups?.['name'];
      if (defaultName !== undefined) return defaultName;
      const namedImports = /^import\s*\{(?<names>[^}]*)\}/u.exec(statement)?.groups?.['names'];
      return namedImports === undefined ? undefined : helmetNamedImport(namedImports);
    });
  const requires = [
    ...code.matchAll(
      new RegExp(
        String.raw`\b(?:const|let|var)\s+(?<name>[A-Za-z_$][\w$]*)\s*=\s*require\(\s*${helmetModulePattern}\s*\)`,
        'gu',
      ),
    ),
  ]
    .filter((match) => !isInsideString(blanked, match.index))
    .map((match) => match.groups?.['name']);
  return [...imports, ...requires].filter((name) => name !== undefined);
}

/**
 * Whether the helmet call at `offset` only initializes a local, unexported variable that the
 * file never uses again, so the middleware it creates is never applied.
 */
function isUnusedMiddleware(blanked: BlankedCode, offset: number): boolean {
  const { code } = blanked;
  const before = code.slice(Math.max(0, offset - 200), offset).trimEnd();
  if (!before.endsWith('=') || /[=!<>]=$/u.test(before)) return false;
  const target = before.slice(0, -1).trimEnd();
  const name = trailingIdentifier(target);
  if (name === '' || name.includes('-')) return false;
  const declaration = target.slice(0, -name.length).trimEnd();
  const keyword = trailingIdentifier(declaration);
  if (!['const', 'let', 'var'].includes(keyword)) return false;
  if (declaration.slice(0, -keyword.length).trimEnd().endsWith('export')) return false;
  const escapedName = name.replaceAll('$', String.raw`\$`);
  const references = [
    ...code.matchAll(new RegExp(String.raw`(?<![\w$])${escapedName}(?![\w$])`, 'gu')),
  ].filter((match) => !isInsideString(blanked, match.index));
  return references.length <= 1;
}

/**
 * A call whose options are a variable (`helmet(options)`, `register(fastifyHelmet, options)`)
 * read from the object literal that variable is initialized with, when the file declares it
 * once and never reassigns or mutates it. Otherwise the call is kept as written.
 */
function resolveOptionsVariable(blanked: BlankedCode, call: HelmetCall): HelmetCall {
  // splitTopLevel drops the empty element a trailing comma leaves.
  const argumentsList = splitTopLevel(call.text);
  const optionsName = argumentsList.at(-1) ?? '';
  if (!/^[A-Za-z_$][\w$]*$/u.test(optionsName) || argumentsList.length > 2) return call;
  const { code } = blanked;
  const escapedName = optionsName.replaceAll('$', String.raw`\$`);
  const declarations = [
    ...maskLiterals(code).matchAll(
      new RegExp(String.raw`\b(?:const|let|var)\s+${escapedName}\b\s*(?::\s*\w+\s*)?=\s*\{`, 'gu'),
    ),
  ];
  const declaration = declarations[0];
  if (declaration === undefined || declarations.length > 1) return call;
  const objectStart = declaration.index + declaration[0].length;
  // Options changed after their initializer are no longer what the literal says.
  if (isAssignedElsewhere(code, optionsName, code.lastIndexOf('=', objectStart), true)) {
    return call;
  }
  const objectEnd = findClosing(code, objectStart, '{', '}');
  return { start: objectStart, text: code.slice(objectStart, objectEnd), usageOffset: call.start };
}

/**
 * Whether the call at `offset` is a statement of its own, such as `helmet();`: it builds a
 * middleware and throws it away. `register(...)` installs what it is given, so it is never one.
 */
function isDiscardedCall(code: string, offset: number): boolean {
  if (code.startsWith('register', offset)) return false;
  const before = code.slice(Math.max(0, offset - 200), offset).trimEnd();
  return before === '' || /[;{}]$/u.test(before);
}

/**
 * `@fastify/helmet` registered with `global: false` only sends headers on routes that opt in
 * (a `helmet` route option other than `false`, or `reply.helmet()`); without any in the same
 * file, it is not credited.
 */
function isOnlyRouteLevel(code: string, call: HelmetCall): boolean {
  if (!new RegExp(String.raw`${propertyKeyPattern('global')}false\b`, 'u').test(call.text)) {
    return false;
  }
  return !/\.helmet\(|[{,]\s*helmet\s*:(?!\s*false\b)/u.test(code);
}

/**
 * The calls that apply helmet: `helmet(...)` (by the imported binding), an inline
 * `require('helmet')(...)`, and `fastify.register(fastifyHelmet, ...)` /
 * `register(import('@fastify/helmet'), ...)`.
 * An import alone, a type-only import, a single helper such as `helmet.hsts()`, text inside
 * a string, or a middleware stored in a variable that is never used is not one.
 */
function findHelmetCalls(blanked: BlankedCode): ReadonlyArray<HelmetCall> {
  const { code } = blanked;
  const bindings = findHelmetBindings(blanked).map((name) => name.replaceAll('$', String.raw`\$`));
  const callees = [
    ...bindings.map((name) => String.raw`(?<![.\w$])${name}\s*\(`),
    ...bindings.map((name) => String.raw`\bregister\(\s*${name}\b`),
    String.raw`\bregister\(\s*(?:await\s+)?(?:import|require)\(\s*['"]@fastify\/helmet['"]\s*\)`,
    // Inline Express middleware: `app.use(require('helmet')(options))`.
    String.raw`(?<![.\w$])require\(\s*['"]helmet['"]\s*\)\s*\(`,
  ];
  const calls: Array<HelmetCall> = [];
  for (const callee of callees) {
    for (const match of code.matchAll(new RegExp(callee, 'gu'))) {
      if (
        isInsideString(blanked, match.index) ||
        isUnusedMiddleware(blanked, match.index) ||
        isDiscardedCall(code, match.index)
      ) {
        continue;
      }
      // A callee ending in `(` is the call itself; `register(` takes the plugin first.
      const argumentsStart = match[0].endsWith('(')
        ? match.index + match[0].length
        : code.indexOf('(', match.index) + 1;
      const argumentsEnd = findClosing(code, argumentsStart, '(', ')');
      const call = resolveOptionsVariable(blanked, {
        start: argumentsStart,
        text: code.slice(argumentsStart, argumentsEnd),
      });
      if (!isOnlyRouteLevel(code, call)) calls.push(call);
    }
  }
  return calls;
}

/** A written helmet CSP directive: its kebab-case name, sources (null removes it) and line. */
interface HelmetDirective {
  readonly name: string;
  readonly sources: ReadonlyArray<string> | undefined;
  /** The list holds a computed element, such as a per-request nonce callback. */
  readonly isDynamic: boolean;
  readonly line: number;
  /** The last line of the directive's value. */
  readonly endLine: number;
}

/** What a callback element returns: an arrow's expression body, or a lone `return` statement. */
function callbackResult(element: string): string | undefined {
  const arrow = /^(?:async\s+)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/u.exec(element);
  const declaration = /^(?:async\s+)?function\b[^(]*\([^)]*\)/u.exec(element);
  const head = arrow ?? declaration;
  if (head === null) return undefined;
  const body = element.slice(head[0].length).trim();
  if (!body.startsWith('{')) return declaration === null ? body : undefined;
  const statement = body.slice(1, -1).trim().replace(/;$/u, '').trimEnd();
  return statement.startsWith('return') ? statement.slice('return'.length).trim() : undefined;
}

/**
 * The value an element of a helmet source list statically has: a whole string literal, or a
 * callback that only returns one. Undefined for anything computed, such as a nonce callback,
 * a spread or a literal changed by a call.
 */
function staticElementValue(element: string): string | undefined {
  const expression = callbackResult(element) ?? element;
  const literal = readLiteralExpression(expression, 0);
  return literal?.end === expression.length ? literal.value : undefined;
}

/** The static sources of a helmet directive array, and whether it holds any other element. */
function readSourceList(list: string): { sources: ReadonlyArray<string>; isDynamic: boolean } {
  const sources: Array<string> = [];
  let isDynamic = false;
  for (const element of splitTopLevel(list)) {
    const value = staticElementValue(element);
    if (value === undefined) isDynamic = true;
    else sources.push(value);
  }
  return { sources, isDynamic };
}

/** A CSP directive name such as `scriptSrc`, `'script-src-elem'` or `frameAncestors`. */
function isDirectiveName(kebabName: string): boolean {
  return /-(?:src|src-elem|src-attr|ancestors)$/u.test(kebabName);
}

function readHelmetDirectives(content: string, call: HelmetCall): ReadonlyArray<HelmetDirective> {
  const directives: Array<HelmetDirective> = [];
  for (const match of call.text.matchAll(/:/gu)) {
    const key = call.text.slice(0, match.index).trimEnd().replace(/['"]$/u, '');
    const name = toKebabCase(trailingIdentifier(key));
    if (!isDirectiveName(name)) continue;
    const afterColon = match.index + 1;
    const valueStart =
      afterColon +
      (call.text.slice(afterColon).length - call.text.slice(afterColon).trimStart().length);
    const line = lineAt(content, call.start + match.index);
    const literal = readLiteralExpression(call.text, valueStart);
    if (call.text.startsWith('null', valueStart)) {
      directives.push({ name, sources: undefined, isDynamic: false, line, endLine: line });
    } else if (
      call.text[valueStart] === '[' &&
      !endsExpression(call.text, findClosing(call.text, valueStart + 1, '[', ']') + 1)
    ) {
      // An array changed by a call, such as `[...].filter(...)`, is not what it lists.
      directives.push({ name, sources: [], isDynamic: true, line, endLine: line });
    } else if (call.text[valueStart] === '[') {
      const listEnd = findClosing(call.text, valueStart + 1, '[', ']');
      directives.push({
        name,
        ...readSourceList(call.text.slice(valueStart + 1, listEnd)),
        line,
        endLine: lineAt(content, call.start + listEnd),
      });
    } else if (literal?.value === undefined) {
      directives.push({ name, sources: [], isDynamic: true, line, endLine: line });
    } else {
      // helmet also accepts a directive as one string of space-separated sources.
      directives.push({
        name,
        sources: literal.value.split(/\s+/u).filter((source) => source !== ''),
        isDynamic: false,
        line,
        endLine: lineAt(content, call.start + literal.end),
      });
    }
  }
  return directives;
}

/**
 * Whether a helmet call's CSP comes from somewhere this parser cannot read: options or
 * `directives` held in a variable or built by a call, or an object spread among them.
 */
function hasUnreadableDirectives(optionsText: string): boolean {
  for (const key of ['contentSecurityPolicy', 'directives']) {
    const match = new RegExp(propertyKeyPattern(key), 'u').exec(optionsText);
    if (match === null) continue;
    const valueStart = skipWhitespace(optionsText, match.index + match[0].length);
    if (/^(?:true|false)\b/u.test(optionsText.slice(valueStart))) continue;
    if (optionsText[valueStart] !== '{') return true;
    // Only a spread of the object itself can replace directive keys; one inside a source
    // array is left to that directive.
    const objectEnd = findClosing(optionsText, valueStart + 1, '{', '}');
    const properties = splitTopLevel(optionsText.slice(valueStart + 1, objectEnd));
    if (properties.some((property) => property.startsWith('...'))) return true;
  }
  return false;
}

/**
 * The CSP one helmet call sends: its default directives (unless `useDefaults: false`)
 * overridden by the ones written out, such as `scriptSrc`, with the line of each written
 * directive. A directive with a computed source (a nonce callback, a variable) keeps its
 * literal sources and is marked unknown, so only checks that do not depend on it run.
 */
function buildHelmetPolicy(
  content: string,
  call: HelmetCall,
  helmetMajor: number | undefined,
): Pick<ConfiguredHeader, 'value' | 'line' | 'unknownDirectives' | 'relatedLines'> & {
  readonly directiveLines: ReadonlyMap<string, number>;
} {
  const useDefaults = new RegExp(
    String.raw`${propertyKeyPattern('useDefaults')}(?<flag>true|false)\b`,
    'u',
  ).exec(call.text)?.groups?.['flag'];
  // Helmet 4 merges the defaults into written-out directives only with `useDefaults: true`.
  const hasDirectives = new RegExp(propertyKeyPattern('directives'), 'u').test(call.text);
  const usesDefaults =
    useDefaults === undefined
      ? !hasDirectives || helmetMajor === undefined || helmetMajor >= 5
      : useDefaults === 'true';
  if (hasUnreadableDirectives(call.text)) {
    return { value: undefined, line: undefined, directiveLines: new Map() };
  }
  const directives = new Map<string, string>(usesDefaults ? helmetDefaultDirectives : []);
  const unknownDirectives = new Set<string>();
  const written = readHelmetDirectives(content, call);
  for (const directive of written) {
    if (directive.sources === undefined) directives.delete(directive.name);
    else directives.set(directive.name, directive.sources.join(' '));
    if (directive.isDynamic) unknownDirectives.add(directive.name);
    else unknownDirectives.delete(directive.name);
  }
  const governing =
    written.find((directive) => directive.name === 'script-src') ??
    written.find((directive) => directive.name === 'default-src') ??
    written[0];
  return {
    value: [...directives].map(([name, sources]) => `${name} ${sources}`.trim()).join('; '),
    line: governing?.line,
    directiveLines: new Map(written.map((directive) => [directive.name, directive.line])),
    relatedLines: written.flatMap((directive) => lineRange(directive.line, directive.endLine)),
    ...(unknownDirectives.size === 0 ? {} : { unknownDirectives }),
  };
}

/** The seconds of a `maxAge` written as a number or a product of numbers, else undefined. */
function evaluateSeconds(expression: string): number | undefined {
  const factors = expression.split('*').map((factor) => factor.trim().replaceAll('_', ''));
  if (factors.some((factor) => !/^\d+$/u.test(factor))) return undefined;
  return factors.reduce((product, factor) => product * Number(factor), 1);
}

/** A literal `maxAge` in one helmet call's `strictTransportSecurity` / `hsts` options. */
function readHelmetHsts(
  content: string,
  call: HelmetCall,
): { value: string; line: number } | undefined {
  const options = new RegExp(
    String.raw`${propertyKeyPattern('(?:strictTransportSecurity|hsts)')}\{(?<body>[^}]*)\}`,
    'u',
  ).exec(call.text);
  const body = options?.groups?.['body'];
  if (options === null || body === undefined) return undefined;
  const maxAge = new RegExp(`${propertyKeyPattern('maxAge')}(?<expression>[^,]*)`, 'u').exec(body);
  const expression = maxAge?.groups?.['expression'];
  if (maxAge === null || expression === undefined) return undefined;
  const seconds = evaluateSeconds(expression);
  if (seconds === undefined) return undefined;
  const bodyStart = options.index + options[0].indexOf('{') + 1;
  return {
    value: `max-age=${seconds.toString()}`,
    line: lineAt(content, call.start + bodyStart + maxAge.index),
  };
}

function findDisablingOption(
  content: string,
  call: HelmetCall,
  options: ReadonlyArray<string>,
): { option: string; line: number } | undefined {
  for (const option of options) {
    const match = new RegExp(String.raw`${propertyKeyPattern(option)}false\b`, 'u').exec(call.text);
    if (match !== null) return { option, line: lineAt(content, call.start + match.index) };
  }
  return undefined;
}

/**
 * The headers each applied `helmet()` / `@fastify/helmet` call sets: all four by default,
 * minus the ones an option such as `frameguard: false` switches off, with the configured CSP
 * and HSTS. Each call is read on its own, so one route's options do not mask another's.
 */
/**
 * Whether a helmet call sends a CSP or Referrer-Policy: helmet 3 and older only send one an
 * option configures; helmet 4 and later send both by default.
 */
function sendsModernDefault(
  call: HelmetCall,
  options: ReadonlyArray<string>,
  helmetMajor: number | undefined,
): boolean {
  return (
    helmetMajor === undefined ||
    helmetMajor >= 4 ||
    options.some((option) => new RegExp(propertyKeyPattern(option), 'u').test(call.text))
  );
}

function parseHelmetUsage(
  filePath: string,
  content: string,
  calls: ReadonlyArray<HelmetCall>,
  helmetMajor: number | undefined,
): { headers: Array<ConfiguredHeader>; disabledHeaders: Array<DisabledHelmetHeader> } {
  const headers: Array<ConfiguredHeader> = [];
  const disabledHeaders: Array<DisabledHelmetHeader> = [];
  for (const call of calls) {
    // Options read from a variable also depend on the call that applies them.
    const usageLines = call.usageOffset === undefined ? [] : [lineAt(content, call.usageOffset)];
    for (const header of helmetDefaultHeaders) {
      const disabling = findDisablingOption(content, call, header.options);
      if (disabling !== undefined) {
        disabledHeaders.push({ name: header.name, filePath, ...disabling });
      } else if (
        (header.name === contentSecurityPolicy || header.name === referrerPolicy) &&
        !sendsModernDefault(call, header.options, helmetMajor)
      ) {
        continue;
      } else if (header.name === contentSecurityPolicy) {
        // `reportOnly: true` sends Content-Security-Policy-Report-Only, which enforces nothing.
        const isReportOnly = new RegExp(
          String.raw`${propertyKeyPattern('reportOnly')}true\b`,
          'u',
        ).test(call.text);
        const policy = buildHelmetPolicy(content, call, helmetMajor);
        headers.push({
          name: isReportOnly ? `${contentSecurityPolicy}-report-only` : contentSecurityPolicy,
          filePath,
          ...policy,
          relatedLines: [...(policy.relatedLines ?? []), ...usageLines],
        });
      } else if (header.name === strictTransportSecurity) {
        const hsts = readHelmetHsts(content, call);
        headers.push({
          name: header.name,
          value: hsts?.value,
          filePath,
          line: hsts?.line,
          relatedLines: [...(hsts === undefined ? [] : [hsts.line]), ...usageLines],
        });
      } else {
        headers.push({
          name: header.name,
          value: undefined,
          filePath,
          line: undefined,
        });
      }
    }
  }
  return { headers, disabledHeaders };
}

/**
 * The root of a method chain such as `reply.code(200)` or `res\n  .status(200)`: `reply`,
 * `res`. A plain function call such as `getResponse()` is kept as it is.
 */
function stripCallChain(objectPath: string): string {
  let chain = objectPath.trimEnd();
  while (chain.endsWith(')')) {
    let depth = 0;
    let open = chain.length - 1;
    for (; open >= 0; open -= 1) {
      if (chain[open] === ')') depth += 1;
      else if (chain[open] === '(') depth -= 1;
      if (depth === 0) break;
    }
    if (open < 0) return chain;
    const callee = chain.slice(0, open).trimEnd();
    const method = /\.\s*[A-Za-z_$][\w$]*$/u.exec(callee);
    if (method === null) return chain;
    chain = callee.slice(0, method.index).trimEnd();
  }
  return chain;
}

/**
 * Whether the callee before a header call's `(` writes a response header: `setHeader`, `set`,
 * `append` or `header` on a response object (`res`, `response.headers`, `reply`, `reply.raw`,
 * `ctx`, `c`), also through a chain such as `reply.code(200).header`. An outgoing request's
 * `request.setHeader(...)` is not one.
 */
function isResponseHeaderCall(callee: string): boolean {
  const method = /\.(?:setHeader|set|append|header)$/u.exec(callee);
  if (method === null) return false;
  const objectPath = stripCallChain(callee.slice(0, method.index));
  const receiver = trailingIdentifier(
    objectPath.endsWith('.headers') ? objectPath.slice(0, -'.headers'.length) : objectPath,
  );
  return /^(?:res|response|reply|raw|ctx|context|c)$|(?:Res|Response|Reply)$/u.test(receiver);
}

/**
 * Response headers set directly in code: `res.setHeader('X-Frame-Options', 'DENY')`,
 * `response.headers.set('Content-Security-Policy', csp)`, `reply.header(...)`. Request
 * headers built with `new Headers()` for `fetch` are not response headers and are skipped.
 */
function parseHeaderCalls(
  filePath: string,
  content: string,
  blanked: BlankedCode,
): ReadonlyArray<ConfiguredHeader> {
  const { code } = blanked;
  const headers: Array<ConfiguredHeader> = [];
  const callPattern =
    /\(\s*(?<quote>['"`])(?<name>content-security-policy|strict-transport-security|x-frame-options|referrer-policy)\k<quote>\s*,\s*/giu;
  for (const match of code.matchAll(callPattern)) {
    if (isInsideString(blanked, match.index)) continue;
    if (!isResponseHeaderCall(code.slice(Math.max(0, match.index - 120), match.index))) continue;
    const name = (match.groups?.['name'] ?? '').toLowerCase();
    const value = readHeaderValue(code, match.index + match[0].length);
    headers.push(toConfiguredHeader(name, filePath, content, value, match.index));
  }
  return headers;
}

/** Text a code file must contain to configure a security header at all. */
const codeHeaderHint =
  /helmet|content-security-policy|strict-transport-security|x-frame-options|referrer-policy/iu;

/**
 * Whether a file's text mentions header configuration at all (helmet, a security header name
 * or nginx `add_header`); a file without it neither sends nor removes security headers.
 */
export function mentionsHeaderConfiguration(content: string): boolean {
  return codeHeaderHint.test(content) || content.includes('add_header');
}

function parseCodeFile(
  filePath: string,
  content: string,
  helmetMajor: number | undefined,
): HeaderSource | undefined {
  // Most source files configure no headers; skip them before scanning.
  if (!codeHeaderHint.test(content)) return undefined;
  const blanked = blankComments(content);
  const headerCalls = parseHeaderCalls(filePath, content, blanked);
  const helmetCalls = findHelmetCalls(blanked);
  if (helmetCalls.length > 0) {
    const helmet = parseHelmetUsage(filePath, content, helmetCalls, helmetMajor);
    return {
      kind: 'helmet',
      filePath,
      headers: [...helmet.headers, ...headerCalls],
      disabledHeaders: helmet.disabledHeaders,
    };
  }
  return headerCalls.length === 0
    ? undefined
    : { kind: 'code', filePath, headers: headerCalls, disabledHeaders: [] };
}

function parseHeaders(
  kind: HeaderSourceKind,
  filePath: string,
  content: string,
): ReadonlyArray<ConfiguredHeader> {
  switch (kind) {
    case 'next-config': {
      return parseNextConfig(filePath, content);
    }
    case 'vercel': {
      return parseVercelConfig(filePath, content);
    }
    case 'netlify': {
      return parseNetlifyToml(filePath, content);
    }
    case 'headers-file': {
      return parseHeadersFile(filePath, content);
    }
    default: {
      return parseNginxConfig(filePath, content);
    }
  }
}

/**
 * Reads the security-header configuration in one file, or undefined when it configures none.
 * A code file counts when it applies helmet or sets one of the security headers itself; a
 * Vercel, Netlify or `_headers` configuration counts even without headers, since it shows
 * where the project is hosted.
 */
export function parseHeaderSource(
  filePath: string,
  content: string,
  options: HeaderParseOptions = {},
): HeaderSource | undefined {
  const kind = headerSourceKindOfPath(filePath);
  if (kind === undefined) return undefined;
  if (kind === 'code' || kind === 'helmet') {
    return parseCodeFile(filePath, content, options.helmetMajor);
  }
  const headers = parseHeaders(kind, filePath, content);
  if (headers.length === 0 && !hostingKinds.has(kind)) return undefined;
  return { kind, filePath, headers, disabledHeaders: [] };
}
