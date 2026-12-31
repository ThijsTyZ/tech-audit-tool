/** One nginx directive (`gzip on;`) or block (`server { … }`) and the line it starts on. */
interface NginxDirective {
  readonly name: string;
  readonly parameters: ReadonlyArray<string>;
  readonly line: number;
  readonly children?: ReadonlyArray<NginxDirective>;
}

/** Whether an nginx `server` block compresses its responses, and the line it starts on. */
export interface NginxServer {
  readonly line: number;
  readonly isCompressed: boolean;
}

/** The compression an nginx config sets up, per server block. */
export interface NginxCompression {
  readonly servers: ReadonlyArray<NginxServer>;
  /** Whether the config's top level (or its `http` block) enables compression for what it includes. */
  readonly isTopLevelCompressed: boolean;
  /** Whether the config includes other files, which may set compression for it. */
  readonly hasInclude: boolean;
}

/** gzip and Brotli switches in effect in a context; undefined is "not set here". */
interface CompressionState {
  readonly isGzipOn?: boolean;
  readonly isBrotliOn?: boolean;
}

interface Token {
  readonly text: string;
  readonly line: number;
}

/** The index just past the quoted nginx string opening at `start`. */
function quotedEnd(content: string, start: number): number {
  const quote = content[start];
  let index = start + 1;
  while (index < content.length && content[index] !== quote) {
    index += content[index] === '\\' ? 2 : 1;
  }
  return index + 1;
}

/** The words and `;`, `{`, `}` punctuation of an nginx config, without comments. */
function tokenize(content: string): ReadonlyArray<Token> {
  const tokens: Array<Token> = [];
  let line = 1;
  let index = 0;
  while (index < content.length) {
    const character = content[index] ?? '';
    if (character === '\n') line += 1;
    if (character === '#') {
      const newline = content.indexOf('\n', index);
      index = newline === -1 ? content.length : newline;
    } else if ([';', '{', '}'].includes(character)) {
      tokens.push({ text: character, line });
      index += 1;
    } else if (/\s/u.test(character)) {
      index += 1;
    } else {
      let end = index;
      while (end < content.length && !/[\s;{}#]/u.test(content[end] ?? '')) {
        end = content[end] === '"' || content[end] === "'" ? quotedEnd(content, end) : end + 1;
      }
      tokens.push({ text: content.slice(index, end), line });
      index = end;
    }
  }
  return tokens;
}

/** The directives of a token stream from `start`, until the `}` closing the current block. */
function parseDirectives(
  tokens: ReadonlyArray<Token>,
  start: number,
): { readonly directives: ReadonlyArray<NginxDirective>; readonly end: number } {
  const directives: Array<NginxDirective> = [];
  let words: Array<Token> = [];
  let index = start;
  while (index < tokens.length) {
    const token = tokens[index];
    index += 1;
    if (token === undefined || token.text === '}') break;
    if (token.text !== ';' && token.text !== '{') {
      words.push(token);
      continue;
    }
    const [nameToken, ...parameterTokens] = words;
    words = [];
    if (nameToken === undefined) continue;
    const directive = {
      name: nameToken.text.toLowerCase(),
      parameters: parameterTokens.map((parameter) => parameter.text.toLowerCase()),
      line: nameToken.line,
    };
    if (token.text === ';') {
      directives.push(directive);
    } else {
      const block = parseDirectives(tokens, index);
      directives.push({ ...directive, children: block.directives });
      index = block.end;
    }
  }
  return { directives, end: index };
}

/** A context's compression state: its parent's, overridden by its own `gzip`/`brotli` switches. */
function stateOf(
  directives: ReadonlyArray<NginxDirective>,
  inherited: CompressionState,
): CompressionState {
  let state = inherited;
  for (const directive of directives) {
    if (directive.children !== undefined) continue;
    const value = directive.parameters[0];
    if (value !== 'on' && value !== 'off') continue;
    if (directive.name === 'gzip') state = { ...state, isGzipOn: value === 'on' };
    if (directive.name === 'brotli') state = { ...state, isBrotliOn: value === 'on' };
  }
  return state;
}

function isCompressing(state: CompressionState): boolean {
  return state.isGzipOn === true || state.isBrotliOn === true;
}

/** The `server` blocks below a context, with the compression each ends up with. */
function serversIn(
  directives: ReadonlyArray<NginxDirective>,
  inherited: CompressionState,
): ReadonlyArray<NginxServer> {
  const state = stateOf(directives, inherited);
  return directives.flatMap((directive) => {
    if (directive.children === undefined) return [];
    if (directive.name === 'server') {
      return [
        { line: directive.line, isCompressed: isCompressing(stateOf(directive.children, state)) },
      ];
    }
    return directive.name === 'http' ? serversIn(directive.children, state) : [];
  });
}

function hasIncludeDirective(directives: ReadonlyArray<NginxDirective>): boolean {
  return directives.some(
    (directive) =>
      directive.name === 'include' ||
      (directive.children !== undefined && hasIncludeDirective(directive.children)),
  );
}

/**
 * The compression an nginx config sets up: each `server` block's effective gzip/Brotli switch
 * (inherited from the top level and `http`, overridden in the server), independent of how the
 * directives are spread over lines.
 */
export function analyzeNginxCompression(content: string): NginxCompression {
  const { directives } = parseDirectives(tokenize(content), 0);
  const topLevelState = stateOf(directives, {});
  const http = directives.find(
    (directive) => directive.name === 'http' && directive.children !== undefined,
  );
  const httpState =
    http?.children === undefined ? topLevelState : stateOf(http.children, topLevelState);
  return {
    servers: serversIn(directives, {}),
    isTopLevelCompressed: isCompressing(httpState),
    hasInclude: hasIncludeDirective(directives),
  };
}

/**
 * Whether an nginx config compresses what it serves: every server block it defines does, or,
 * for a snippet without servers, its top level enables compression.
 */
export function isNginxConfigCompressing(content: string): boolean {
  const { servers, isTopLevelCompressed } = analyzeNginxCompression(content);
  return servers.length === 0
    ? isTopLevelCompressed
    : servers.every((server) => server.isCompressed);
}
