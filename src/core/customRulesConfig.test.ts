import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import { validateCustomRules } from './customRulesConfig';

describe('validateCustomRules', () => {
  const configPath = '/project/.techauditrc.json';
  let warnSpy: MockInstance<(...data: ReadonlyArray<unknown>) => void>;

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    warnSpy.mockRestore();
  });

  const warnings = (): ReadonlyArray<string> => warnSpy.mock.calls.map((call) => String(call[0]));

  it('returns undefined when the section is absent', () => {
    expect(validateCustomRules(undefined, configPath)).toBeUndefined();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it('rejects a non-array section', () => {
    expect(validateCustomRules({ id: 'x' }, configPath)).toBeUndefined();
    expect(warnings()[0]).toContain('Expected an array');
  });

  it('accepts one valid rule of every type and normalizes single globs to arrays', () => {
    const rules = validateCustomRules(
      [
        {
          id: 'no-lodash',
          type: 'forbiddenImport',
          message: 'No lodash',
          severity: 'high',
          recommendation: 'Use native methods.',
          files: 'src/**',
          imports: 'lodash',
        },
        {
          id: 'no-debugger',
          type: 'forbiddenPattern',
          message: 'No debugger',
          pattern: String.raw`\bdebugger\b`,
          flags: 'i',
          exclude: ['scripts/**'],
        },
        { id: 'readme', type: 'requiredFile', message: 'README required', path: 'README.md' },
        { id: 'short', type: 'maxFileLines', message: 'Too long', maxLines: 400 },
      ],
      configPath,
    );

    expect(rules).toEqual([
      {
        id: 'no-lodash',
        type: 'forbiddenImport',
        message: 'No lodash',
        severity: 'high',
        recommendation: 'Use native methods.',
        files: ['src/**'],
        imports: ['lodash'],
      },
      {
        id: 'no-debugger',
        type: 'forbiddenPattern',
        message: 'No debugger',
        pattern: String.raw`\bdebugger\b`,
        flags: 'i',
        exclude: ['scripts/**'],
      },
      { id: 'readme', type: 'requiredFile', message: 'README required', path: 'README.md' },
      { id: 'short', type: 'maxFileLines', message: 'Too long', maxLines: 400 },
    ]);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['a non-object entry', 'not-a-rule', 'Expected an object'],
    ['a missing id', { type: 'requiredFile', message: 'm', path: 'a' }, '"id"'],
    ['a missing message', { id: 'a', type: 'requiredFile', path: 'a' }, '"message"'],
    ['an unknown type', { id: 'a', type: 'banana', message: 'm' }, '"type" must be one of'],
    [
      'an unknown severity',
      { id: 'a', type: 'requiredFile', message: 'm', path: 'a', severity: 'fatal' },
      '"severity"',
    ],
    [
      'an empty recommendation',
      { id: 'a', type: 'requiredFile', message: 'm', path: 'a', recommendation: '' },
      '"recommendation"',
    ],
    ['a missing imports list', { id: 'a', type: 'forbiddenImport', message: 'm' }, '"imports"'],
    [
      'an invalid files scope',
      { id: 'a', type: 'forbiddenImport', message: 'm', imports: ['x'], files: [] },
      '"files"',
    ],
    [
      'an invalid exclude scope',
      { id: 'a', type: 'maxFileLines', message: 'm', maxLines: 5, exclude: 3 },
      '"exclude"',
    ],
    ['a missing pattern', { id: 'a', type: 'forbiddenPattern', message: 'm' }, '"pattern"'],
    [
      'an invalid regular expression',
      { id: 'a', type: 'forbiddenPattern', message: 'm', pattern: '(' },
      'not a valid regular expression',
    ],
    [
      'a stateful regular-expression flag',
      { id: 'a', type: 'forbiddenPattern', message: 'm', pattern: 'x', flags: 'g' },
      '"flags"',
    ],
    ['a missing path', { id: 'a', type: 'requiredFile', message: 'm' }, '"path"'],
    [
      'a non-integer line limit',
      { id: 'a', type: 'maxFileLines', message: 'm', maxLines: 2.5 },
      '"maxLines"',
    ],
    [
      'a zero line limit',
      { id: 'a', type: 'maxFileLines', message: 'm', maxLines: 0 },
      '"maxLines"',
    ],
  ])('drops a rule with %s and warns', (_label, rule, expectedWarning) => {
    expect(validateCustomRules([rule], configPath)).toBeUndefined();
    expect(warnings()[0]).toContain(expectedWarning);
    expect(warnings()[0]).toContain('customRules[0]');
  });

  it('keeps the valid rules when another one is invalid', () => {
    const rules = validateCustomRules(
      [
        { id: 'bad', type: 'maxFileLines', message: 'm' },
        { id: 'good', type: 'requiredFile', message: 'm', path: 'README.md' },
      ],
      configPath,
    );

    expect(rules?.map((rule) => rule.id)).toEqual(['good']);
    expect(warnings()).toHaveLength(1);
  });

  it('ignores a later rule that repeats an id', () => {
    const rules = validateCustomRules(
      [
        { id: 'readme', type: 'requiredFile', message: 'first', path: 'README.md' },
        { id: 'readme', type: 'requiredFile', message: 'second', path: 'README.md' },
      ],
      configPath,
    );

    expect(rules?.map((rule) => rule.message)).toEqual(['first']);
    expect(warnings()[0]).toContain('Duplicate custom rule id "readme"');
  });
});
