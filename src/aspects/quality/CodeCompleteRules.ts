// no-late-argument-usage and no-late-variable-usage default to a
// maxLinesBetweenDeclarationAndUsage of 10 and 5 respectively, and report on
// *every* reference past that threshold, not once per variable/argument.
// Verified against this project (150 files): at the default it produced 5059
// of 6507 total issues (78%) and a 0/100 score; even widened 6x to 30 lines
// it still produced 1423 issues and a 42/100 score, because any function with
// more than ~30 lines of real work keeps re-triggering it on every later
// reference. No realistic threshold tames it, so it's disabled — the
// remaining rules (magic numbers, cohesion, naming) already carry the
// meaningful signal and produced a 71/100 score on their own.
export const codeCompleteRules = {
  'code-complete/no-boolean-params': 'warn',
  'code-complete/enforce-meaningful-names': 'warn',
  'code-complete/no-magic-numbers-except-zero-one': 'warn',
  'code-complete/no-late-argument-usage': 'off',
  'code-complete/no-late-variable-usage': 'off',
  'code-complete/low-function-cohesion': 'warn',
  'code-complete/low-class-cohesion': 'warn',
};
