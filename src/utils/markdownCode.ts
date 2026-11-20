/**
 * Collision-safe Markdown code delimiters. A fixed single backtick or triple-backtick fence
 * around content that itself contains backticks (code, file names, quoted PR text) closes
 * early and turns the rest of the content into live Markdown, so the delimiter is always one
 * backtick longer than the longest backtick run inside.
 */

function longestBacktickRun(text: string): number {
  let longest = 0;
  for (const match of text.matchAll(/`+/g)) {
    longest = Math.max(longest, match[0].length);
  }
  return longest;
}

/**
 * Wraps text in an inline code span that its own backticks cannot close. Line breaks are shown
 * as `\n`, since a code span must stay on one line to stay inside its paragraph.
 */
export function formatInlineCode(text: string): string {
  const singleLine = text.replaceAll(/\r\n|\n|\r/g, String.raw`\n`);
  const delimiter = '`'.repeat(longestBacktickRun(singleLine) + 1);
  // Markdown strips one space on each side, so padding keeps edge backticks and spaces intact.
  const padding = /^[ `]|[ `]$/.test(singleLine) ? ' ' : '';
  return `${delimiter}${padding}${singleLine}${padding}${delimiter}`;
}

/** Wraps content in a fenced code block whose fence no line of the content can close. */
export function formatCodeFence(content: string, infoString = ''): string {
  const fence = '`'.repeat(Math.max(3, longestBacktickRun(content) + 1));
  return `${fence}${infoString}\n${content}\n${fence}`;
}
