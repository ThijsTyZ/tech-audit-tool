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

interface StringLiteral {
  /** The unescaped text; undefined for a template literal with an interpolation. */
  readonly value: string | undefined;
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
  let value: string | undefined = '';
  let index = start + 1;
  while (index < content.length) {
    const character = content[index];
    if (character === '\\') {
      const escape = readEscape(content, index);
      if (value !== undefined) value += escape.text;
      index += escape.length;
      continue;
    }
    if (character === quote) return { value, start, end: index + 1 };
    // A template literal with an interpolation is not a constant.
    if (quote === '`' && character === '$' && content[index + 1] === '{') {
      value = undefined;
      index = skipInterpolation(content, index + 2);
      continue;
    }
    if (value !== undefined) value += character ?? '';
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

/** `content` with every comment replaced by spaces (newlines kept), so offsets stay valid. */
function blankComments(content: string): string {
  let result = '';
  let index = 0;
  while (index < content.length) {
    const character = content[index] ?? '';
    const next = content[index + 1];
    if (isQuote(character)) {
      const end = readStringLiteral(content, index)?.end ?? content.length;
      result += content.slice(index, end);
      index = end;
    } else if (character === '/' && (next === '/' || next === '*')) {
      const end = next === '/' ? lineCommentEnd(content, index) : blockCommentEnd(content, index);
      result += content.slice(index, end).replaceAll(/[^\n]/gu, ' ');
      index = end;
    } else if (character === '/' && startsRegularExpression(result)) {
      // A regular-expression literal is kept whole, so quotes inside it are not strings.
      const lineEnd = lineCommentEnd(content, index);
      const end = findRegularExpressionEnd(content.slice(0, lineEnd), index) ?? index + 1;
      result += content.slice(index, end);
      index = end;
    } else {
      result += character;
      index += 1;
    }
  }
  return result;
}

function* stringLiterals(code: string): Generator<StringLiteral> {
  let index = 0;
  while (index < code.length) {
    const character = code[index];
    if (isQuote(character)) {
      const literal = readStringLiteral(code, index);
      if (literal === undefined) return;
      yield literal;
      index = literal.end;
    } else {
      index += 1;
    }
  }
}

/**
 * Whether the expression ends after the operand ending at `end`: a delimiter, a line break
 * before a new statement (automatic semicolon insertion), or a `.trim()` that keeps the
 * policy. A concatenation, `.replace(...)` or any other continuation does not end it.
 */
function endsExpression(code: string, end: number): boolean {
  let rest = code.slice(end);
  while (rest.trimStart().startsWith('.trim()')) {
    rest = rest.trimStart().slice('.trim()'.length);
  }
  const trimmed = rest.trimStart();
  if (trimmed === '' || /^[,;)}\]]/u.test(trimmed)) return true;
  const hasLineBreak = /^[ \t]*\r?\n/u.test(rest);
  return hasLineBreak && !/^[-+*/%.?:&|^[(`<>=!]/u.test(trimmed);
}

/** The string literal a `const`/`let`/`var` binding named `name` is initialized with. */
function resolveBinding(code: string, name: string): StringLiteral | undefined {
  const escapedName = name.replaceAll('$', String.raw`\$`);
  const declaration = new RegExp(String.raw`\b(?:const|let|var)\s+${escapedName}\b`, 'u').exec(
    code,
  );
  if (declaration === null) return undefined;
  const afterName = code.slice(declaration.index + declaration[0].length);
  const initializer = afterName.trimStart();
  if (!initializer.startsWith('=') || initializer.startsWith('==')) return undefined;
  const afterEquals = initializer.slice(1);
  const literalStart =
    code.length - afterEquals.length + (afterEquals.length - afterEquals.trimStart().length);
  const literal = readStringLiteral(code, literalStart);
  return literal?.value !== undefined && endsExpression(code, literal.end) ? literal : undefined;
}

/**
 * The header value written at `offset`: a complete string literal, or a variable bound to one
 * (optionally `.trim()`med). Any other expression, such as a concatenation, a function call
 * or a conditional, is left unknown rather than read as a partial policy.
 */
function readHeaderValue(
  code: string,
  offset: number,
): { value: string | undefined; offset: number | undefined } {
  const literal = readStringLiteral(code, offset);
  if (literal !== undefined) {
    const isComplete = literal.value !== undefined && endsExpression(code, literal.end);
    return isComplete ? { value: literal.value, offset } : { value: undefined, offset };
  }
  const identifier = /^[A-Za-z_$][\w$]*/u.exec(code.slice(offset))?.[0];
  if (identifier !== undefined && endsExpression(code, offset + identifier.length)) {
    const bound = resolveBinding(code, identifier);
    if (bound !== undefined) return { value: bound.value, offset: bound.start };
  }
  return { value: undefined, offset: undefined };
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
function parseNextConfig(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const code = blankComments(content);
  const headers: Array<ConfiguredHeader> = [];
  for (const match of code.matchAll(/\bkey\s*:\s*(?<quote>['"`])(?<name>[\w-]+)\k<quote>/gu)) {
    const name = (match.groups?.['name'] ?? '').toLowerCase();
    const objectStart = code.lastIndexOf('{', match.index) + 1;
    const objectEnd = findClosing(code, objectStart, '{', '}');
    const objectText = code.slice(objectStart, objectEnd);
    // `has`/`missing` conditions of redirects and rewrites match request headers.
    if (/(?:^|[,{\s])type\s*:/u.test(objectText)) continue;
    const valueMatch = /(?:^|[,{\s])value\s*:\s*/u.exec(objectText);
    const value =
      valueMatch === null
        ? { value: undefined, offset: undefined }
        : readHeaderValue(code, objectStart + valueMatch.index + valueMatch[0].length);
    headers.push({
      name,
      value: value.value,
      filePath,
      line: lineAt(content, value.offset ?? match.index),
    });
  }
  return headers;
}

interface VercelHeaderEntry {
  readonly key?: unknown;
  readonly value?: unknown;
}

interface VercelConfig {
  readonly headers?: ReadonlyArray<{ readonly headers?: ReadonlyArray<VercelHeaderEntry> }>;
  readonly routes?: ReadonlyArray<{ readonly headers?: Readonly<Record<string, unknown>> }>;
}

function lineOfText(content: string, text: string): number | undefined {
  const offset = content.indexOf(text);
  return offset === -1 ? undefined : lineAt(content, offset);
}

/** `headers[].headers[]` entries and the legacy `routes[].headers` objects of `vercel.json`. */
function parseVercelConfig(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  let config: VercelConfig;
  try {
    config = JSON.parse(content) as VercelConfig;
  } catch {
    return [];
  }
  const pairs: Array<[string, unknown]> = [];
  for (const rule of config.headers ?? []) {
    for (const entry of rule.headers ?? []) {
      if (typeof entry.key === 'string') pairs.push([entry.key, entry.value]);
    }
  }
  for (const route of config.routes ?? []) {
    pairs.push(...Object.entries(route.headers ?? {}));
  }
  return pairs.map(([name, value]) => {
    const stringValue = typeof value === 'string' ? value : undefined;
    const valueLine =
      stringValue === undefined ? undefined : lineOfText(content, JSON.stringify(stringValue));
    return {
      name: name.toLowerCase(),
      value: stringValue,
      filePath,
      line: valueLine ?? lineOfText(content, JSON.stringify(name)),
    };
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
    headers.push({ name: name.toLowerCase(), value: value?.value, filePath, line: lineIndex + 1 });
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
    const directive =
      /\badd_header\s+(?<name>[\w-]+)\s+(?<value>"[^"]*"|'[^']*'|["'].*|[^\s;]+)/u.exec(code);
    if (directive?.groups === undefined) continue;
    headers.push({
      name: (directive.groups['name'] ?? '').toLowerCase(),
      value: nginxLiteralValue((directive.groups['value'] ?? '').trim()),
      filePath,
      line: index + 1,
    });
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
}

/**
 * The calls that apply helmet: `helmet(...)` (by the imported binding) and
 * `fastify.register(fastifyHelmet, ...)` / `register(import('@fastify/helmet'), ...)`.
 * An import alone, a type-only import or a single helper such as `helmet.hsts()` is not one.
 */
function findHelmetCalls(code: string): ReadonlyArray<HelmetCall> {
  const bindings = [
    ...[...code.matchAll(/\bfrom\s+['"](?:helmet|@fastify\/helmet)['"]/gu)].map((match) =>
      /^import\s+(?!type\b)(?<name>[A-Za-z_$][\w$]*)/u.exec(
        code.slice(code.lastIndexOf('import', match.index)),
      ),
    ),
    ...code.matchAll(
      /\b(?:const|let|var)\s+(?<name>[A-Za-z_$][\w$]*)\s*=\s*require\(\s*['"](?:helmet|@fastify\/helmet)['"]\s*\)/gu,
    ),
  ]
    .map((match) => match?.groups?.['name'])
    .filter((name) => name !== undefined)
    .map((name) => name.replaceAll('$', String.raw`\$`));
  const callees = [
    ...bindings.map((name) => String.raw`(?<![.\w$])${name}\s*\(`),
    ...bindings.map((name) => String.raw`\bregister\(\s*${name}\b`),
    String.raw`\bregister\(\s*(?:await\s+)?(?:import|require)\(\s*['"]@fastify\/helmet['"]\s*\)`,
  ];
  const calls: Array<HelmetCall> = [];
  for (const callee of callees) {
    for (const match of code.matchAll(new RegExp(callee, 'gu'))) {
      const argumentsStart = code.indexOf('(', match.index) + 1;
      const argumentsEnd = findClosing(code, argumentsStart, '(', ')');
      calls.push({ start: argumentsStart, text: code.slice(argumentsStart, argumentsEnd) });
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
}

/** The string sources of a helmet directive array, and whether it holds anything else. */
function readSourceList(list: string): { sources: ReadonlyArray<string>; isDynamic: boolean } {
  const sources: Array<string> = [];
  let remainder = '';
  let index = 0;
  for (const literal of stringLiterals(list)) {
    remainder += list.slice(index, literal.start);
    index = literal.end;
    if (literal.value === undefined) remainder += 'dynamic';
    else sources.push(literal.value);
  }
  remainder += list.slice(index);
  return { sources, isDynamic: !/^[\s,]*$/u.test(remainder) };
}

/** A CSP directive name such as `scriptSrc`, `'script-src-elem'` or `frameAncestors`. */
function isDirectiveName(kebabName: string): boolean {
  return /-(?:src|src-elem|src-attr|ancestors)$/u.test(kebabName);
}

/** The identifier (letters, digits, `_`, `$`, `-`) that `text` ends with. */
function trailingIdentifier(text: string): string {
  let start = text.length;
  while (start > 0 && /[\w$-]/u.test(text[start - 1] ?? '')) start -= 1;
  return text.slice(start);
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
    if (call.text.startsWith('null', valueStart)) {
      directives.push({ name, sources: undefined, isDynamic: false, line });
    } else if (call.text[valueStart] === '[') {
      const listEnd = findClosing(call.text, valueStart + 1, '[', ']');
      directives.push({ name, ...readSourceList(call.text.slice(valueStart + 1, listEnd)), line });
    } else {
      directives.push({ name, sources: [], isDynamic: true, line });
    }
  }
  return directives;
}

/**
 * The CSP helmet sends: its default directives (unless `useDefaults: false`) overridden by
 * the ones written out, such as `scriptSrc`, with the line of each written directive. The
 * value is unknown when a directive is computed (a nonce callback, a variable).
 */
function buildHelmetPolicy(
  content: string,
  calls: ReadonlyArray<HelmetCall>,
): Pick<ConfiguredHeader, 'value' | 'line'> & {
  readonly directiveLines: ReadonlyMap<string, number>;
} {
  const usesDefaults = !calls.some((call) => /\buseDefaults\s*:\s*false\b/u.test(call.text));
  const directives = new Map<string, string>(usesDefaults ? helmetDefaultDirectives : []);
  const written = calls.flatMap((call) => readHelmetDirectives(content, call));
  for (const directive of written) {
    if (directive.sources === undefined) directives.delete(directive.name);
    else directives.set(directive.name, directive.sources.join(' '));
  }
  const governing =
    written.find((directive) => directive.name === 'script-src') ??
    written.find((directive) => directive.name === 'default-src') ??
    written[0];
  const isDynamic = written.some((directive) => directive.isDynamic);
  return {
    value: isDynamic
      ? undefined
      : [...directives].map(([name, sources]) => `${name} ${sources}`.trim()).join('; '),
    line: governing?.line,
    directiveLines: new Map(written.map((directive) => [directive.name, directive.line])),
  };
}

/** The seconds of a `maxAge` written as a number or a product of numbers, else undefined. */
function evaluateSeconds(expression: string): number | undefined {
  const factors = expression.split('*').map((factor) => factor.trim().replaceAll('_', ''));
  if (factors.some((factor) => !/^\d+$/u.test(factor))) return undefined;
  return factors.reduce((product, factor) => product * Number(factor), 1);
}

/** A literal `maxAge` in helmet's `strictTransportSecurity` / `hsts` options. */
function readHelmetHsts(
  content: string,
  calls: ReadonlyArray<HelmetCall>,
): { value: string; line: number } | undefined {
  for (const call of calls) {
    const options = /\b(?:strictTransportSecurity|hsts)\s*:\s*\{(?<body>[^}]*)\}/u.exec(call.text);
    const body = options?.groups?.['body'];
    if (options === null || body === undefined) continue;
    const maxAge = /\bmaxAge\s*:(?<expression>[^,]*)/u.exec(body);
    const expression = maxAge?.groups?.['expression'];
    if (maxAge === null || expression === undefined) continue;
    const seconds = evaluateSeconds(expression);
    if (seconds === undefined) return undefined;
    const bodyStart = options.index + options[0].indexOf('{') + 1;
    return {
      value: `max-age=${seconds.toString()}`,
      line: lineAt(content, call.start + bodyStart + maxAge.index),
    };
  }
  return undefined;
}

function findDisablingOption(
  content: string,
  calls: ReadonlyArray<HelmetCall>,
  options: ReadonlyArray<string>,
): { option: string; line: number } | undefined {
  for (const call of calls) {
    for (const option of options) {
      const match = new RegExp(String.raw`\b${option}\s*:\s*false\b`, 'u').exec(call.text);
      if (match !== null) return { option, line: lineAt(content, call.start + match.index) };
    }
  }
  return undefined;
}

/**
 * The headers applied `helmet()` / `@fastify/helmet` sets: all four by default, minus the ones
 * an option such as `frameguard: false` switches off, with the configured CSP and HSTS.
 */
function parseHelmetUsage(
  filePath: string,
  content: string,
  calls: ReadonlyArray<HelmetCall>,
): { headers: Array<ConfiguredHeader>; disabledHeaders: Array<DisabledHelmetHeader> } {
  const headers: Array<ConfiguredHeader> = [];
  const disabledHeaders: Array<DisabledHelmetHeader> = [];
  for (const header of helmetDefaultHeaders) {
    const disabling = findDisablingOption(content, calls, header.options);
    if (disabling !== undefined) {
      disabledHeaders.push({ name: header.name, filePath, ...disabling });
      continue;
    }
    if (header.name === contentSecurityPolicy) {
      const policy = buildHelmetPolicy(content, calls);
      // `reportOnly: true` sends Content-Security-Policy-Report-Only, which enforces nothing.
      const isReportOnly = calls.some((call) => /\breportOnly\s*:\s*true\b/u.test(call.text));
      headers.push({
        name: isReportOnly ? `${contentSecurityPolicy}-report-only` : contentSecurityPolicy,
        filePath,
        ...policy,
      });
    } else if (header.name === strictTransportSecurity) {
      const hsts = readHelmetHsts(content, calls);
      headers.push({ name: header.name, value: hsts?.value, filePath, line: hsts?.line });
    } else {
      headers.push({ name: header.name, value: undefined, filePath, line: undefined });
    }
  }
  return { headers, disabledHeaders };
}

/**
 * Whether the callee before a header call's `(` writes a response header: `.setHeader`, or
 * `set`/`append`/`header` on a response object (`res`, `response.headers`, `reply`, `ctx`, `c`).
 */
function isResponseHeaderCall(callee: string): boolean {
  if (callee.endsWith('.setHeader')) return true;
  const method = /\.(?:set|append|header)$/u.exec(callee);
  if (method === null) return false;
  const objectPath = callee.slice(0, method.index);
  const receiver = trailingIdentifier(
    objectPath.endsWith('.headers') ? objectPath.slice(0, -'.headers'.length) : objectPath,
  );
  return /^(?:res|response|reply|ctx|context|c)$|(?:Res|Response|Reply)$/u.test(receiver);
}

/**
 * Response headers set directly in code: `res.setHeader('X-Frame-Options', 'DENY')`,
 * `response.headers.set('Content-Security-Policy', csp)`, `reply.header(...)`. Request
 * headers built with `new Headers()` for `fetch` are not response headers and are skipped.
 */
function parseHeaderCalls(
  filePath: string,
  content: string,
  code: string,
): ReadonlyArray<ConfiguredHeader> {
  const headers: Array<ConfiguredHeader> = [];
  const callPattern =
    /\(\s*(?<quote>['"`])(?<name>content-security-policy|strict-transport-security|x-frame-options|referrer-policy)\k<quote>\s*,\s*/giu;
  for (const match of code.matchAll(callPattern)) {
    if (!isResponseHeaderCall(code.slice(Math.max(0, match.index - 120), match.index))) continue;
    const name = (match.groups?.['name'] ?? '').toLowerCase();
    const value = readHeaderValue(code, match.index + match[0].length);
    headers.push({
      name,
      value: value.value,
      filePath,
      line: lineAt(content, value.offset ?? match.index),
    });
  }
  return headers;
}

function parseCodeFile(filePath: string, content: string): HeaderSource | undefined {
  const code = blankComments(content);
  const headerCalls = parseHeaderCalls(filePath, content, code);
  const helmetCalls = findHelmetCalls(code);
  if (helmetCalls.length > 0) {
    const helmet = parseHelmetUsage(filePath, content, helmetCalls);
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
export function parseHeaderSource(filePath: string, content: string): HeaderSource | undefined {
  const kind = headerSourceKindOfPath(filePath);
  if (kind === undefined) return undefined;
  if (kind === 'code' || kind === 'helmet') return parseCodeFile(filePath, content);
  const headers = parseHeaders(kind, filePath, content);
  if (headers.length === 0 && !hostingKinds.has(kind)) return undefined;
  return { kind, filePath, headers, disabledHeaders: [] };
}
