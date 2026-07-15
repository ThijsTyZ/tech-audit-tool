/**
 * Precomputes newline character offsets for O(log n) index-to-line lookups.
 * Returns a sorted array of character positions where each newline occurs.
 */
export function buildLineIndex(content: string): ReadonlyArray<number> {
  const offsets: Array<number> = [];
  let position = content.indexOf('\n');
  while (position !== -1) {
    offsets.push(position);
    position = content.indexOf('\n', position + 1);
  }
  return offsets;
}

/**
 * Returns the 1-based line number for a given character offset using
 * binary search over precomputed newline positions.
 */
export function getLineNumber(lineIndex: ReadonlyArray<number>, offset: number): number {
  let low = 0;
  let high = lineIndex.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if ((lineIndex[mid] ?? 0) < offset) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low + 1;
}
