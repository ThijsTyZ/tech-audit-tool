/**
 * Removes every trailing occurrence of the given characters, e.g. trailing slashes from a URL.
 * A loop instead of `/[…]+$/`, which backtracks quadratically on long runs that are not at the end.
 */
export function trimTrailing(value: string, characters: string): string {
  let end = value.length;
  while (end > 0 && characters.includes(value.charAt(end - 1))) {
    end--;
  }
  return value.slice(0, end);
}
