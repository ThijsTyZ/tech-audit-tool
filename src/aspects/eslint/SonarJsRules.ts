export const sonarJsRules: Record<string, unknown> = {
  // SonarJS Rules (Recommended for bugs and quality)
  'sonarjs/no-all-duplicated-branches': 'error',
  'sonarjs/no-element-overwrite': 'error',
  'sonarjs/no-extra-arguments': 'error',
  'sonarjs/no-identical-conditions': 'error',
  'sonarjs/no-identical-expressions': 'error',
  'sonarjs/no-use-of-empty-return-value': 'error',
  'sonarjs/no-collapsible-if': 'error',
  'sonarjs/no-collection-size-mischeck': 'error',
  'sonarjs/no-duplicated-branches': 'error',
  'sonarjs/no-gratuitous-expressions': 'error',
  'sonarjs/no-identical-functions': 'error',
  'sonarjs/no-inverted-boolean-check': 'error',
  'sonarjs/no-redundant-boolean': 'error',
  'sonarjs/no-redundant-jump': 'error',
  'sonarjs/no-same-line-conditional': 'error',
  'sonarjs/no-unused-collection': 'error',
  'sonarjs/prefer-immediate-return': 'error',
  'sonarjs/prefer-object-literal': 'error',
  'sonarjs/prefer-single-boolean-return': 'error',
  'sonarjs/prefer-while': 'error',

  // Quality and Complexity
  'sonarjs/cognitive-complexity': ['warn', 25],
  'sonarjs/no-ignored-exceptions': 'error',
  'sonarjs/no-nested-functions': 'error',
  'sonarjs/function-return-type': 'error',
  'sonarjs/no-nested-template-literals': 'error',

  // Security and OS
  'sonarjs/no-clear-text-protocols': 'error',
  'sonarjs/os-command': 'error',
  'sonarjs/no-os-command-from-path': 'error',

  // Regex and Collections
  // Runs in Docker against docker/package.json (eslint-plugin-sonarjs ^3), which only knows the
  // old name; v4 renamed it to `super-linear-regex` but still accepts `slow-regex`.
  'sonarjs/slow-regex': 'error',
  'sonarjs/duplicates-in-character-class': 'error',
  'sonarjs/prefer-regexp-exec': 'error',
  'sonarjs/concise-regex': 'error',
  'sonarjs/no-misleading-array-reverse': 'error',
  'sonarjs/updated-loop-counter': 'error',
  'sonarjs/single-char-in-character-classes': 'error',
};
