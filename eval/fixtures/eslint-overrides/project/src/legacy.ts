/* eslint-disable */
export function parse(input: any): any {
  // eslint-disable-next-line @typescript-eslint/no-unsafe-return
  return JSON.parse(input);
}

export const answer: any = 42; // eslint-disable-line @typescript-eslint/no-explicit-any

// eslint-disable-next-line no-console -- CLI entry point prints its result
console.log(answer);
