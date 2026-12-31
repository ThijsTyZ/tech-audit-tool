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
  depth: number;
}

function newSite(address: string, line: number): SiteBuilder {
  return { address, line, isCompressed: false, hasImport: false };
}

/**
 * Handles a line outside every block: a block opening (global options, snippet or site), or the
 * address of a single site written without braces. Returns whether the line was consumed.
 */
function scanTopLevelLine(state: ScanState, tokens: ReadonlyArray<string>, line: number): boolean {
  if (tokens.at(-1) === '{') {
    const isSite = blockKind(tokens) === 'site';
    state.current = isSite ? newSite(tokens.slice(0, -1).join(' '), line) : undefined;
    if (state.current !== undefined) state.sites.push(state.current);
    state.depth = 1;
    return true;
  }
  if (state.sites.length > 0) return false;
  state.current = newSite(tokens.join(' '), line);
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

/**
 * The sites of a Caddyfile, each with whether its own block enables compression. Directives
 * of the global options block and of snippets belong to no site. A Caddyfile with a single
 * site may leave out the braces; its directives then follow the address line.
 */
export function analyzeCaddySites(content: string): ReadonlyArray<CaddySite> {
  const state: ScanState = { sites: [], current: undefined, isBracelessSite: false, depth: 0 };
  for (const [index, line] of content.split('\n').entries()) {
    const tokens = lineTokens(line);
    if (tokens.length === 0) continue;
    const isTopLevel = state.depth === 0 && !state.isBracelessSite;
    if (isTopLevel && scanTopLevelLine(state, tokens, index + 1)) continue;
    scanBlockLine(state, tokens);
  }
  return state.sites;
}

/** Whether a Caddyfile compresses what it serves: every site enables (or may import) `encode`. */
export function isCaddyfileCompressing(content: string): boolean {
  const sites = analyzeCaddySites(content);
  return sites.length > 0 && sites.every((site) => site.isCompressed || site.hasImport);
}
