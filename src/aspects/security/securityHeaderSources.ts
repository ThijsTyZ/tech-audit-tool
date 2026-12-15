import path from 'node:path';

import { fileFilters } from '../../utils/fileFilters';

/** Where a project configures the HTTP response headers it sends. */
export type HeaderSourceKind =
  'next-config' | 'vercel' | 'netlify' | 'headers-file' | 'nginx' | 'helmet' | 'code';

/** One header a source sets. `value` is undefined when it is not a literal (or a default). */
export interface ConfiguredHeader {
  /** Lower-case header name, e.g. `content-security-policy`. */
  readonly name: string;
  readonly value: string | undefined;
  readonly filePath: string;
  readonly line: number | undefined;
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

const codeExtensions: ReadonlyArray<string> = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
const nextConfigPattern = /(?:^|\/)next\.config\.(?:js|mjs|cjs|ts|mts)$/u;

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

function lineAt(content: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < content.length; index += 1) {
    if (content[index] === '\n') line += 1;
  }
  return line;
}

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

/** The kind of header configuration a file can hold, judged by its path alone. */
export function headerSourceKindOfPath(filePath: string): HeaderSourceKind | undefined {
  const posixPath = toPosix(filePath);
  const baseName = path.posix.basename(posixPath);
  if (nextConfigPattern.test(posixPath)) return 'next-config';
  if (baseName === 'vercel.json') return 'vercel';
  if (baseName === 'netlify.toml') return 'netlify';
  if (baseName === '_headers') return 'headers-file';
  if (baseName.endsWith('.conf')) return 'nginx';
  if (
    codeExtensions.some((extension) => baseName.endsWith(extension)) &&
    fileFilters.isSourceFile(filePath)
  ) {
    return 'code';
  }
  return undefined;
}

/** A JavaScript string or template literal starting at `start` (the quote), unescaped. */
function readStringLiteral(content: string, start: number): string | undefined {
  const quote = content[start];
  if (quote !== "'" && quote !== '"' && quote !== '`') return undefined;
  let value = '';
  let index = start + 1;
  while (index < content.length) {
    const character = content[index];
    if (character === '\\') {
      value += content[index + 1] ?? '';
      index += 2;
      continue;
    }
    if (character === quote) return value;
    // A template literal with an interpolation is not a constant.
    if (quote === '`' && character === '$' && content[index + 1] === '{') return undefined;
    value += character ?? '';
    index += 1;
  }
  return undefined;
}

/** The first string literal in `content` that looks like a CSP (has a script or default source). */
function findContentSecurityPolicyLiteral(content: string): string | undefined {
  for (const match of content.matchAll(/['"`]/gu)) {
    const literal = readStringLiteral(content, match.index);
    if (literal !== undefined && /\b(?:default|script)-src\b/u.test(literal)) return literal;
  }
  return undefined;
}

/**
 * Header entries in a Next.js config: the key/value objects returned from its headers
 * function. A CSP value built in a variable falls back to the CSP-like literal in the file.
 */
function parseNextConfig(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const headers: Array<ConfiguredHeader> = [];
  for (const match of content.matchAll(/\bkey\s*:\s*(?<quote>['"`])(?<name>[\w-]+)\k<quote>/gu)) {
    const name = (match.groups?.['name'] ?? '').toLowerCase();
    const rest = content.slice(match.index + match[0].length, match.index + match[0].length + 400);
    const valueMatch = /^\s*,\s*value\s*:\s*/u.exec(rest);
    let value =
      valueMatch === null
        ? undefined
        : readStringLiteral(content, match.index + match[0].length + valueMatch[0].length);
    if (value === undefined && name === contentSecurityPolicy) {
      value = findContentSecurityPolicyLiteral(content);
    }
    headers.push({ name, value, filePath, line: lineAt(content, match.index) });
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
  return pairs.map(([name, value]) => ({
    name: name.toLowerCase(),
    value: typeof value === 'string' ? value : undefined,
    filePath,
    line: lineOfText(content, `"${name}"`),
  }));
}

/** The name/value lines inside the headers.values tables of a netlify.toml. */
function parseNetlifyToml(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const headers: Array<ConfiguredHeader> = [];
  let isInsideValues = false;
  for (const [index, rawLine] of content.split('\n').entries()) {
    const line = rawLine.trim();
    if (line.startsWith('[')) {
      isInsideValues = line === '[headers.values]';
      continue;
    }
    if (!isInsideValues) continue;
    const entry = /^"?(?<name>[\w-]+)"?\s*=\s*(?<quote>["'])(?<value>.*)\k<quote>$/u.exec(line);
    if (entry?.groups === undefined) continue;
    headers.push({
      name: (entry.groups['name'] ?? '').toLowerCase(),
      value: entry.groups['value'],
      filePath,
      line: index + 1,
    });
  }
  return headers;
}

/** Indented `Name: value` lines under a path in a Netlify / Cloudflare Pages `_headers` file. */
function parseHeadersFile(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const headers: Array<ConfiguredHeader> = [];
  for (const [index, line] of content.split('\n').entries()) {
    if (!/^\s/u.test(line)) continue;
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

/** The add_header directives of an nginx config, with their (unquoted) values. */
function parseNginxConfig(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const headers: Array<ConfiguredHeader> = [];
  for (const [index, line] of content.split('\n').entries()) {
    const code = line.split('#', 1)[0] ?? '';
    const directive = /\badd_header\s+(?<name>[\w-]+)\s+(?<value>"[^"]*"|'[^']*'|[^\s;]+)/u.exec(
      code,
    );
    if (directive?.groups === undefined) continue;
    const value = directive.groups['value'] ?? '';
    headers.push({
      name: (directive.groups['name'] ?? '').toLowerCase(),
      value: /^["']/u.test(value) ? value.slice(1, -1) : value,
      filePath,
      line: index + 1,
    });
  }
  return headers;
}

function toKebabCase(name: string): string {
  return name.replaceAll(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`);
}

/**
 * The CSP helmet sends for a configured contentSecurityPolicy, built from the source lists
 * (string literals only) of the directives written out in the file, such as scriptSrc.
 */
function readHelmetDirectives(content: string): { value: string; line: number } | undefined {
  const directives: Array<string> = [];
  let firstLine: number | undefined;
  const directivePattern =
    /(?<name>\b[a-z]+Src\b|['"][a-z-]+-src['"])\s*:\s*\[(?<sources>[^\]]*)\]/gu;
  for (const match of content.matchAll(directivePattern)) {
    const name = toKebabCase((match.groups?.['name'] ?? '').replaceAll(/['"]/gu, ''));
    const sources = [...(match.groups?.['sources'] ?? '').matchAll(/(["'`])(.*?)\1/gu)].map(
      (source) => source[2] ?? '',
    );
    directives.push([name, ...sources].join(' '));
    firstLine ??= lineAt(content, match.index);
  }
  return firstLine === undefined ? undefined : { value: directives.join('; '), line: firstLine };
}

function isHelmetFile(content: string): boolean {
  return /(?:from\s+|require\(\s*)['"](?:helmet|@fastify\/helmet)['"]/u.test(content);
}

/**
 * The headers `helmet()` / `@fastify/helmet` sets: all four by default, minus the ones an
 * option such as `frameguard: false` switches off. A configured CSP is read from its directives.
 */
function parseHelmetUsage(filePath: string, content: string): HeaderSource {
  const headers: Array<ConfiguredHeader> = [];
  const disabledHeaders: Array<DisabledHelmetHeader> = [];
  for (const header of helmetDefaultHeaders) {
    const disabling = header.options
      .map((option) => ({
        option,
        match: new RegExp(String.raw`\b${option}\s*:\s*false\b`, 'u').exec(content),
      }))
      .find((candidate) => candidate.match !== null);
    if (disabling?.match === undefined || disabling.match === null) {
      headers.push({ name: header.name, value: undefined, filePath, line: undefined });
    } else {
      disabledHeaders.push({
        name: header.name,
        option: disabling.option,
        filePath,
        line: lineAt(content, disabling.match.index),
      });
    }
  }
  const directives = readHelmetDirectives(content);
  if (directives !== undefined) {
    const index = headers.findIndex((header) => header.name === contentSecurityPolicy);
    if (index !== -1) {
      headers[index] = {
        name: contentSecurityPolicy,
        value: directives.value,
        filePath,
        line: directives.line,
      };
    }
  }
  return { kind: 'helmet', filePath, headers, disabledHeaders };
}

/**
 * Headers set directly in code: `res.setHeader('X-Frame-Options', 'DENY')`,
 * `response.headers.set('Content-Security-Policy', csp)`, `reply.header(...)`.
 */
function parseHeaderCalls(filePath: string, content: string): ReadonlyArray<ConfiguredHeader> {
  const headers: Array<ConfiguredHeader> = [];
  const callPattern =
    /\.(?:setHeader|set|header|append)\(\s*(?<quote>['"`])(?<name>(?:content-security-policy|strict-transport-security|x-frame-options|referrer-policy))\k<quote>\s*,\s*/giu;
  for (const match of content.matchAll(callPattern)) {
    const name = (match.groups?.['name'] ?? '').toLowerCase();
    let value = readStringLiteral(content, match.index + match[0].length);
    if (value === undefined && name === contentSecurityPolicy) {
      value = findContentSecurityPolicyLiteral(content);
    }
    headers.push({ name, value, filePath, line: lineAt(content, match.index) });
  }
  return headers;
}

function headersOnly(
  kind: HeaderSourceKind,
  filePath: string,
  headers: ReadonlyArray<ConfiguredHeader>,
): HeaderSource | undefined {
  return headers.length === 0 ? undefined : { kind, filePath, headers, disabledHeaders: [] };
}

/**
 * Reads the security-header configuration in one file, or undefined when it configures none.
 * A code file counts when it uses helmet or sets one of the security headers itself.
 */
export function parseHeaderSource(filePath: string, content: string): HeaderSource | undefined {
  const kind = headerSourceKindOfPath(filePath);
  switch (kind) {
    case 'next-config': {
      return headersOnly(kind, filePath, parseNextConfig(filePath, content));
    }
    case 'vercel': {
      return headersOnly(kind, filePath, parseVercelConfig(filePath, content));
    }
    case 'netlify': {
      return headersOnly(kind, filePath, parseNetlifyToml(filePath, content));
    }
    case 'headers-file': {
      return headersOnly(kind, filePath, parseHeadersFile(filePath, content));
    }
    case 'nginx': {
      return headersOnly(kind, filePath, parseNginxConfig(filePath, content));
    }
    case 'code':
    case 'helmet': {
      if (isHelmetFile(content)) return parseHelmetUsage(filePath, content);
      return headersOnly('code', filePath, parseHeaderCalls(filePath, content));
    }
    default: {
      return undefined;
    }
  }
}
