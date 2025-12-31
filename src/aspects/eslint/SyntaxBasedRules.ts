// Syntax-based rules focused on bug prevention and code quality
// ONLY native ESLint rules - no style preferences, only quality and correctness
export const syntaxBasedRules: Record<string, unknown> = {
  // Critical bugs and security
  'array-callback-return': 'error',
  eqeqeq: 'error',
  'guard-for-in': 'error',
  'no-alert': 'error',
  'no-array-constructor': 'error',
  'no-caller': 'error',
  'no-case-declarations': 'error',
  'no-console': 'warn',
  'no-constructor-return': 'error',
  'no-debugger': 'error',
  'no-delete-var': 'error',
  'no-dupe-class-members': 'error',
  'no-duplicate-case': 'error',
  'no-empty': 'warn',
  'no-empty-pattern': 'error',
  'no-eval': 'error',
  'no-extend-native': 'error',
  'no-fallthrough': 'error',
  'no-global-assign': 'error',
  'no-implicit-coercion': 'warn',
  'no-implicit-globals': 'error',
  'no-implied-eval': 'error',
  'no-invalid-this': 'error',
  'no-iterator': 'error',
  'no-label-var': 'error',
  'no-labels': 'error',
  'no-loop-func': 'error',
  'no-multi-assign': 'warn',
  'no-multi-str': 'error',
  'no-new': 'error',
  'no-new-func': 'error',
  'no-new-wrappers': 'error',
  'no-object-constructor': 'error',
  'no-octal': 'error',
  'no-octal-escape': 'error',
  'no-param-reassign': 'warn',
  'no-proto': 'error',
  'no-redeclare': 'error',
  'no-return-assign': 'error',
  'no-script-url': 'error',
  'no-self-assign': 'error',
  'no-self-compare': 'error',
  'no-sequences': 'error',
  'no-shadow-restricted-names': 'error',
  'no-throw-literal': 'error',
  'no-unreachable': 'error',
  'no-unused-labels': 'error',
  'no-var': 'error',
  'no-with': 'error',
  'prefer-const': 'error', // Immutability - prevents bugs
  'prefer-promise-reject-errors': 'error',
  radix: 'error',
  'require-await': 'error',
  'symbol-description': 'error',

  // Switch statement correctness
  'default-case': 'warn',
  'default-case-last': 'error',
  'no-restricted-syntax': [
    'warn',
    {
      selector: 'SwitchCase[test=null] > BlockStatement[body.length=1] > BreakStatement',
      message:
        'Empty default case found. Either remove it, handle the case, or add a comment explaining why it is ignored.',
    },
    {
      selector: 'SwitchCase[test=null][consequent.length=1] > BreakStatement',
      message:
        'Empty default case found. Either remove it, handle the case, or add a comment explaining why it is ignored.',
    },
  ],

  // Commented code detection
  'no-commented-code/no-commented-code': 'error',
};
