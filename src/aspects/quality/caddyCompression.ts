/** A site of a Caddyfile and whether it compresses its responses. */
export interface CaddySite {
  /** The site address as written (`example.com, www.example.com`). */
  readonly address: string;
  readonly line: number;
  /** Whether the site's block (or one of its routes) has an `encode` directive. */
  readonly isCompressed: boolean;
  /** Whether the site imports a snippet or file, which may enable compression for it. */
  readonly hasImport: boolean;
}

interface SiteBuilder {
  readonly address: string;
  readonly line: number;
  isCompressed: boolean;
  hasImport: boolean;
}

/** The whitespace-separated tokens of a Caddyfile line, without its comment. */
function lineTokens(line: string): ReadonlyArray<string> {
  const tokens: Array<string> = [];
  for (const token of line.trim().split(/\s+/u)) {
    if (token.startsWith('#')) break;
    if (token !== '') tokens.push(token);
  }
  return tokens;
}

/** What a depth-0 line opening a block starts: the global options, a snippet or a site. */
function blockKind(tokens: ReadonlyArray<string>): 'global' | 'snippet' | 'site' {
  if (tokens.length === 1) return 'global';
  return (tokens[0] ?? '').startsWith('(') ? 'snippet' : 'site';
}

/** Where the line scan of a Caddyfile is. */
interface ScanState {
  readonly sites: Array<SiteBuilder>;
  current: SiteBuilder | undefined;
  isBracelessSite: boolean;
  hasTopLevelImport: boolean;
  /** Address tokens of a site header continued on the next line (`example.com,`). */
  pendingAddress: Array<string>;
  /** Line of the first address line of a continued site header. */
  pendingLine: number;
  depth: number;
}

function newSite(address: string, line: number): SiteBuilder {
  return { address, line, isCompressed: false, hasImport: false };
}

/**
 * Handles a line outside every block: a top-level `import` (of more sites or snippets), a site
 * address continued on the next line (ending in `,`), a block opening (global options,
 * snippet or site), or the address of a single site written without braces. Returns whether
 * the line was consumed.
 */
function scanTopLevelLine(state: ScanState, tokens: ReadonlyArray<string>, line: number): boolean {
  if (tokens[0] === 'import' && state.pendingAddress.length === 0) {
    state.hasTopLevelImport = true;
    return true;
  }
  if (tokens.at(-1)?.endsWith(',') === true) {
    if (state.pendingAddress.length === 0) state.pendingLine = line;
    state.pendingAddress.push(...tokens);
    return true;
  }
  const headerTokens = [...state.pendingAddress, ...tokens];
  const headerLine = state.pendingAddress.length > 0 ? state.pendingLine : line;
  state.pendingAddress = [];
  if (tokens.at(-1) === '{') {
    const isSite = blockKind(headerTokens) === 'site';
    state.current = isSite ? newSite(headerTokens.slice(0, -1).join(' '), headerLine) : undefined;
    if (state.current !== undefined) state.sites.push(state.current);
    state.depth = 1;
    return true;
  }
  if (state.sites.length > 0) return false;
  state.current = newSite(headerTokens.join(' '), headerLine);
  state.sites.push(state.current);
  state.isBracelessSite = true;
  return true;
}

/** Handles a line inside a site or block: `encode` and `import` directives and braces. */
function scanBlockLine(state: ScanState, tokens: ReadonlyArray<string>): void {
  const { current } = state;
  if (current !== undefined && tokens[0] === 'encode') current.isCompressed = true;
  if (current !== undefined && tokens[0] === 'import') current.hasImport = true;
  if (tokens.at(-1) === '{') state.depth += 1;
  if (tokens[0] !== '}') return;
  state.depth = Math.max(0, state.depth - 1);
  if (state.depth === 0 && !state.isBracelessSite) state.current = undefined;
}

/** The sites a Caddyfile defines itself, and whether it imports more at its top level. */
export interface CaddyfileCompression {
  readonly sites: ReadonlyArray<CaddySite>;
  /** Whether a top-level `import` pulls in further sites, which are judged in their own file. */
  readonly hasTopLevelImport: boolean;
}

/**
 * The sites of a Caddyfile, each with whether its own block enables compression. Directives
 * of the global options block and of snippets belong to no site, and a top-level `import`
 * defines no site here. A Caddyfile with a single site may leave out the braces; its
 * directives then follow the address line.
 */
export function analyzeCaddyfile(content: string): CaddyfileCompression {
  const state: ScanState = {
    sites: [],
    current: undefined,
    isBracelessSite: false,
    hasTopLevelImport: false,
    pendingAddress: [],
    pendingLine: 0,
    depth: 0,
  };
  for (const [index, line] of content.split('\n').entries()) {
    const tokens = lineTokens(line);
    if (tokens.length === 0) continue;
    const isTopLevel = state.depth === 0 && !state.isBracelessSite;
    if (isTopLevel && scanTopLevelLine(state, tokens, index + 1)) continue;
    scanBlockLine(state, tokens);
  }
  return { sites: state.sites, hasTopLevelImport: state.hasTopLevelImport };
}

/**
 * Whether a Caddyfile compresses what it serves: every site it defines enables (or may import)
 * `encode`, and it defines or imports at least one site.
 */
export function isCaddyfileCompressing(content: string): boolean {
  const { sites, hasTopLevelImport } = analyzeCaddyfile(content);
  const isEverySiteCompressed = sites.every((site) => site.isCompressed || site.hasImport);
  return isEverySiteCompressed && (sites.length > 0 || hasTopLevelImport);
}
