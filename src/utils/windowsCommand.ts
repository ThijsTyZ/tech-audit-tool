/** Characters that cmd.exe interprets; each one is escaped with a caret. */
const commandShellMetaCharacters = /([()\][%!^"`<>&|;, *?])/gu;

/** Escapes one argument for cmd.exe, so that it arrives at the program exactly as given. */
function escapeArgument(argument: string): string {
  // Backslashes before a double quote, and at the end, are doubled so that the program's
  // own argument parsing keeps them; then the whole argument is quoted for that parser.
  let quoted = '"';
  let pendingBackslashes = 0;
  for (const character of argument) {
    if (character === '\\') {
      pendingBackslashes++;
      continue;
    }
    const isQuote = character === '"';
    quoted += '\\'.repeat(isQuote ? pendingBackslashes * 2 + 1 : pendingBackslashes) + character;
    pendingBackslashes = 0;
  }
  quoted += `${'\\'.repeat(pendingBackslashes * 2)}"`;
  return quoted.replaceAll(commandShellMetaCharacters, '^$1');
}

export interface WindowsShellInvocation {
  readonly file: string;
  readonly commandArguments: ReadonlyArray<string>;
}

/**
 * How to run a command through cmd.exe. Windows cannot start the `npm.cmd` / `npx.cmd` shims
 * of a standard Node installation directly, only through a shell. Every argument is escaped,
 * so that file names and other values cannot be interpreted by that shell. Run the result
 * with `windowsVerbatimArguments: true`.
 */
export function toWindowsShellInvocation(
  command: string,
  commandArguments: ReadonlyArray<string>,
  commandShell = 'cmd.exe',
): WindowsShellInvocation {
  const commandLine = [
    command.replaceAll(commandShellMetaCharacters, '^$1'),
    ...commandArguments.map((argument) => escapeArgument(argument)),
  ].join(' ');
  return { file: commandShell, commandArguments: ['/d', '/s', '/c', `"${commandLine}"`] };
}
