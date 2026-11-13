import { describe, expect, it } from 'vitest';

import { toWindowsShellInvocation } from './windowsCommand';

describe('toWindowsShellInvocation', () => {
  it('runs the command through cmd.exe with quoted arguments', () => {
    expect(toWindowsShellInvocation('npm', ['audit', '--json'])).toEqual({
      file: 'cmd.exe',
      commandArguments: ['/d', '/s', '/c', '"npm ^"audit^" ^"--json^""'],
    });
  });

  it('escapes shell metacharacters so that an argument cannot run another command', () => {
    const { commandArguments } = toWindowsShellInvocation('npx', ['eslint', 'a&calc.ts', '%PATH%']);

    expect(commandArguments[3]).toBe('"npx ^"eslint^" ^"a^&calc.ts^" ^"^%PATH^%^""');
  });

  it('keeps quotes and trailing backslashes inside an argument', () => {
    const { commandArguments } = toWindowsShellInvocation(
      'tool',
      [String.raw`say "hi"`, String.raw`C:\out\ `.trim()],
      String.raw`C:\Windows\cmd.exe`,
    );

    expect(commandArguments[3]).toBe(String.raw`"tool ^"say^ \^"hi\^"^" ^"C:\out\\^""`);
  });
});
