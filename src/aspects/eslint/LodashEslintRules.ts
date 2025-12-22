/**
 * Recommended ESLint rules for projects using Lodash.
 * These rules are designed to be used with eslint-plugin-lodash
 * and eslint-plugin-you-dont-need-lodash-underscore.
 */
export const lodashEslintRules: Record<string, unknown> = {
  // eslint-plugin-lodash
  'lodash/import-scope': ['error', 'member'],
  'lodash/prop-shorthand': ['warn', 'always'],
  'lodash/matches-shorthand': ['warn', 'always', 3],
  'lodash/prefer-lodash-method': 'off', // We actually prefer native methods
  'lodash/prefer-lodash-typecheck': 'warn',
  'lodash/prefer-get': 'warn',
  'lodash/prefer-includes': 'warn',
  'lodash/prefer-is-nil': 'warn',
  'lodash/prefer-lodash-chain': 'off', // Chaining is often discouraged for bundle size
  'lodash/prefer-map': 'off', // Native map is preferred
  'lodash/prefer-filter': 'off', // Native filter is preferred
  'lodash/no-commit': 'error',
  'lodash/no-double-unwrap': 'error',
  'lodash/no-extra-args': 'error',
  'lodash/path-style': ['warn', 'string'],

  // eslint-plugin-you-dont-need-lodash-underscore
  // We enable these as warnings to encourage migration to native JS
  'you-dont-need-lodash-underscore/all': 'warn',
};
