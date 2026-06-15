/**
 * Returns the 1-based line number of the first line containing searchText,
 * or undefined when not found.
 */
export function findLineInFile(content: string, searchText: string): number | undefined {
  const lines = content.split('\n');
  for (const [index, line] of lines.entries()) {
    if (line.includes(searchText)) {
      return index + 1;
    }
  }
  return undefined;
}

/**
 * Returns the 1-based line number where a JSON key is declared (e.g. `"target":`),
 * or undefined when not found.
 */
export function findLineOfJsonKey(content: string, key: string): number | undefined {
  return findLineInFile(content, `"${key}":`);
}
