/** One nginx directive (`gzip on;`) or block (`server { … }`) and the line it starts on. */
interface NginxDirective {
  readonly name: string;
  readonly parameters: ReadonlyArray<string>;
  readonly line: number;
  readonly children?: ReadonlyArray<NginxDirective>;
}

/** An nginx config file of the project. */
export interface NginxConfigFile {
  /** Project-relative POSIX path. */
  readonly path: string;
  readonly content: string;
}

/** An nginx `server` block and whether it ends up compressing its responses. */
export interface NginxServer {
  /** The config file the block is written in. */
  readonly path: string;
  readonly line: number;
  /**
   * Whether the server compresses: undefined when an `include` on its way that is not part of
   * the project may switch compression on.
   */
  readonly isCompressed: boolean | undefined;
}

/** The compression the nginx configs of a project set up. */
export interface NginxCompression {
  readonly servers: ReadonlyArray<NginxServer>;
  /**
   * Whether a config without servers, included by no other project config, enables compression
   * at its top level (or in its `http` block) for the servers it is included into.
   */
  readonly isSnippetCompressing: boolean;
}

/** A directive after `include`s of project files have been replaced by their directives. */
interface ExpandedDirective {
  readonly name: string;
  readonly parameters: ReadonlyArray<string>;
  readonly line: number;
  /** The config file the directive is written in. */
  readonly path: string;
  /** An `include` of a file outside the project, which may set any directive. */
  readonly isUnresolvedInclude: boolean;
  readonly children?: ReadonlyArray<ExpandedDirective>;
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

/** A word without the quotes around it: `"on"` is `on`. */
function unquoted(word: string): string {
  const quote = word[0];
  const isQuoted = word.length >= 2 && (quote === '"' || quote === "'") && word.at(-1) === quote;
  return isQuoted ? word.slice(1, -1) : word;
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
      parameters: parameterTokens.map((parameter) => unquoted(parameter.text).toLowerCase()),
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

/** Included files that hold no compression settings: MIME maps and proxy parameter lists. */
function isParameterFile(pattern: string): boolean {
  const fileName = pattern.split('/').at(-1) ?? '';
  return fileName.endsWith('.types') || fileName.endsWith('_params');
}

/** Whether a path segment matches an nginx include pattern segment with `*` wildcards. */
function matchesWildcard(segment: string, pattern: string): boolean {
  const [first = '', ...rest] = pattern.split('*');
  const last = rest.pop();
  if (last === undefined) return segment === first;
  if (!segment.startsWith(first)) return false;
  let position = first.length;
  for (const part of rest) {
    const found = segment.indexOf(part, position);
    if (found === -1) return false;
    position = found + part.length;
  }
  return segment.length - last.length >= position && segment.endsWith(last);
}

function directoryOf(filePath: string): string {
  const slash = filePath.lastIndexOf('/');
  return slash === -1 ? '' : filePath.slice(0, slash);
}

/**
 * The project configs an `include` pattern refers to. nginx resolves relative patterns against
 * its configuration prefix and absolute ones (`/etc/nginx/conf.d/*.conf`) on the server, so a
 * project file matches when its last two path segments match the pattern's (`conf.d/*.conf`),
 * or, for a bare file pattern (`*.conf`), when it sits next to the including file.
 */
function includedPaths(
  pattern: string,
  includingPath: string,
  paths: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const patternSegments = pattern
    .toLowerCase()
    .split('/')
    .filter((segment) => segment !== '');
  const compared = patternSegments.slice(-2);
  return paths.filter((candidate) => {
    if (candidate === includingPath) return false;
    const segments = candidate.toLowerCase().split('/');
    if (patternSegments.length === 1 && directoryOf(candidate) !== directoryOf(includingPath)) {
      return false;
    }
    const tail = segments.slice(-compared.length);
    return (
      tail.length === compared.length &&
      tail.every((segment, index) => matchesWildcard(segment, compared[index] ?? ''))
    );
  });
}

interface ExpansionInput {
  readonly parsed: ReadonlyMap<string, ReadonlyArray<NginxDirective>>;
  readonly paths: ReadonlyArray<string>;
}

/**
 * The directives of a config with every `include` of a project config replaced by that config's
 * directives, as nginx does when it loads the configuration. `visiting` guards include cycles.
 */
function expand(
  directives: ReadonlyArray<NginxDirective>,
  filePath: string,
  input: ExpansionInput,
  visiting: ReadonlySet<string>,
): ReadonlyArray<ExpandedDirective> {
  return directives.flatMap((directive): ReadonlyArray<ExpandedDirective> => {
    const base: ExpandedDirective = {
      name: directive.name,
      parameters: directive.parameters,
      line: directive.line,
      path: filePath,
      isUnresolvedInclude: false,
    };
    if (directive.children !== undefined) {
      return [{ ...base, children: expand(directive.children, filePath, input, visiting) }];
    }
    const pattern = directive.parameters[0];
    if (directive.name !== 'include' || pattern === undefined) return [base];
    const targets = includedPaths(pattern, filePath, input.paths);
    if (targets.length === 0) {
      return isParameterFile(pattern) ? [] : [{ ...base, isUnresolvedInclude: true }];
    }
    return targets.flatMap((target) => {
      const targetDirectives = input.parsed.get(target);
      if (targetDirectives === undefined || visiting.has(target)) return [];
      return expand(targetDirectives, target, input, new Set([...visiting, target]));
    });
  });
}

/** Compression switches in effect in a context, and whether an unknown include may change them. */
interface ContextState {
  readonly compression: CompressionState;
  readonly isUncertain: boolean;
}

/** A context's state: its parent's, overridden by its own `gzip`/`brotli` switches. */
function stateOf(
  directives: ReadonlyArray<ExpandedDirective>,
  inherited: ContextState,
): ContextState {
  let { compression, isUncertain } = inherited;
  for (const directive of directives) {
    if (directive.children !== undefined) continue;
    if (directive.isUnresolvedInclude) isUncertain = true;
    const value = directive.parameters[0];
    if (value !== 'on' && value !== 'off') continue;
    if (directive.name === 'gzip') compression = { ...compression, isGzipOn: value === 'on' };
    if (directive.name === 'brotli') compression = { ...compression, isBrotliOn: value === 'on' };
  }
  return { compression, isUncertain };
}

function isCompressing(state: CompressionState): boolean {
  return state.isGzipOn === true || state.isBrotliOn === true;
}

/** The `server` blocks below a context, with the compression each ends up with. */
function serversIn(
  directives: ReadonlyArray<ExpandedDirective>,
  inherited: ContextState,
): ReadonlyArray<NginxServer> {
  const state = stateOf(directives, inherited);
  return directives.flatMap((directive): ReadonlyArray<NginxServer> => {
    if (directive.children === undefined) return [];
    if (directive.name === 'http') return serversIn(directive.children, state);
    if (directive.name !== 'server') return [];
    const server = stateOf(directive.children, state);
    const isCompressed = isCompressing(server.compression) ? true : undefined;
    return [
      {
        path: directive.path,
        line: directive.line,
        isCompressed: server.isUncertain ? isCompressed : (isCompressed ?? false),
      },
    ];
  });
}

/** How much a server's state says for it: compressed, then undecided, then uncompressed. */
function compressionRank(server: NginxServer): number {
  if (server.isCompressed === undefined) return 1;
  return server.isCompressed ? 2 : 0;
}

/** One server per block, with the most favorable state any config including it gives it. */
function mergeServers(servers: ReadonlyArray<NginxServer>): ReadonlyArray<NginxServer> {
  const byLocation = new Map<string, NginxServer>();
  for (const server of servers) {
    const key = `${server.path}:${server.line.toString()}`;
    const known = byLocation.get(key);
    if (known === undefined || compressionRank(server) > compressionRank(known)) {
      byLocation.set(key, server);
    }
  }
  return [...byLocation.values()];
}

/**
 * The compression the nginx configs of a project set up: each `server` block's effective
 * gzip/Brotli switch, inherited from the top level and `http` and overridden in the server,
 * independent of how the directives are spread over lines. `include`s of project configs are
 * followed, so a server in `conf.d/site.conf` inherits `gzip on;` from the `http` block of the
 * `nginx.conf` including it; an include of a file outside the project leaves an uncompressed
 * server undecided.
 */
export function analyzeNginxConfigs(files: ReadonlyArray<NginxConfigFile>): NginxCompression {
  const parsed = new Map(
    files.map((file) => [file.path, parseDirectives(tokenize(file.content), 0).directives]),
  );
  const input: ExpansionInput = { parsed, paths: files.map((file) => file.path) };
  const included = new Set<string>();
  for (const [filePath, directives] of parsed) {
    const visit = (nodes: ReadonlyArray<NginxDirective>): void => {
      for (const node of nodes) {
        if (node.children !== undefined) visit(node.children);
        const pattern = node.parameters[0];
        if (node.name !== 'include' || pattern === undefined) continue;
        for (const target of includedPaths(pattern, filePath, input.paths)) included.add(target);
      }
    };
    visit(directives);
  }
  const roots = [...parsed.keys()].filter((filePath) => !included.has(filePath));
  const unknown: ContextState = { compression: {}, isUncertain: false };
  const servers: Array<NginxServer> = [];
  let isSnippetCompressing = false;
  for (const root of roots) {
    const directives = expand(parsed.get(root) ?? [], root, input, new Set([root]));
    const rootServers = serversIn(directives, unknown);
    servers.push(...rootServers);
    if (rootServers.length > 0) continue;
    const topLevel = stateOf(directives, unknown);
    const http = directives.find((directive) => directive.name === 'http');
    const httpState = http?.children === undefined ? topLevel : stateOf(http.children, topLevel);
    if (isCompressing(httpState.compression)) isSnippetCompressing = true;
  }
  return { servers: mergeServers(servers), isSnippetCompressing };
}
