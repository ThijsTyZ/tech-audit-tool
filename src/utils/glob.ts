/** Escapes a literal glob character for use inside a regular expression. */
function escapeRegExpCharacter(character: string): string {
  return character.replaceAll(/[.+^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * Translates a glob (without anchors) into a regular-expression source. `**` crosses path
 * separators (and `**\/` also matches zero directories), `*` stays within one segment, `?`
 * matches a single character and `{a,b}` matches either alternative.
 */
function globToRegExpSource(pattern: string): string {
  let source = '';
  let index = 0;

  while (index < pattern.length) {
    const character = pattern[index];
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        // `**/` also matches zero directories, so `**/*.css` matches `main.css`.
        if (pattern[index + 2] === '/') {
          source += '(?:.*/)?';
          index += 3;
        } else {
          source += '.*';
          index += 2;
        }
        continue;
      }
      source += '[^/]*';
      index += 1;
      continue;
    }
    if (character === '?') {
      source += '[^/]';
      index += 1;
      continue;
    }
    if (character === '{') {
      const closingIndex = pattern.indexOf('}', index + 1);
      if (closingIndex !== -1) {
        const alternatives = pattern
          .slice(index + 1, closingIndex)
          .split(',')
          .map((alternative) => globToRegExpSource(alternative));
        source += `(?:${alternatives.join('|')})`;
        index = closingIndex + 1;
        continue;
      }
    }
    source += character === undefined ? '' : escapeRegExpCharacter(character);
    index += 1;
  }

  return source;
}

/**
 * Compiles a glob into an anchored regular expression matched against POSIX-style relative
 * paths. Supports `**` (across segments), `*` (within a segment), `?` and `{a,b}`.
 */
export function globToRegExp(pattern: string): RegExp {
  return new RegExp(`^${globToRegExpSource(pattern)}$`);
}

/** Whether `pattern` uses any glob syntax, as opposed to naming one literal path. */
export function hasGlobSyntax(pattern: string): boolean {
  return /[*?{]/.test(pattern);
}

/** Whether `filePath` matches at least one of `patterns`. */
export function matchesAnyGlob(filePath: string, patterns: ReadonlyArray<RegExp>): boolean {
  return patterns.some((pattern) => pattern.test(filePath));
}
