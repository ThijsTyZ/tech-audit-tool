// Angular component/service/directive rules (eslint-plugin @angular-eslint).
// Applied to *.ts files via the shared TypeScript ESLint config block.
export const angularEslintRules: Record<string, unknown> = {
  '@angular-eslint/component-class-suffix': 'error',
  '@angular-eslint/directive-class-suffix': 'error',
  '@angular-eslint/contextual-lifecycle': 'error',
  '@angular-eslint/no-empty-lifecycle-method': 'error',
  '@angular-eslint/use-lifecycle-interface': 'warn',
  '@angular-eslint/no-input-rename': 'error',
  '@angular-eslint/no-output-rename': 'error',
  '@angular-eslint/no-output-native': 'error',
  '@angular-eslint/no-output-on-prefix': 'error',
  '@angular-eslint/no-conflicting-lifecycle': 'error',
  '@angular-eslint/no-host-metadata-property': 'warn',
  '@angular-eslint/no-inputs-metadata-property': 'error',
  '@angular-eslint/no-outputs-metadata-property': 'error',
  '@angular-eslint/use-pipe-transform-interface': 'error',
  '@angular-eslint/prefer-on-push-component-change-detection': 'warn',
  '@angular-eslint/prefer-standalone': 'warn',
};

// Angular template rules (eslint-plugin-template @angular-eslint/template).
// Applied to *.html files via the dedicated template config block, using the
// Angular template parser. Passed to the Docker generator via ESLINT_TEMPLATE_RULES.
export const angularTemplateEslintRules: Record<string, unknown> = {
  '@angular-eslint/template/banana-in-box': 'error',
  '@angular-eslint/template/no-negated-async': 'error',
  '@angular-eslint/template/eqeqeq': 'warn',
  '@angular-eslint/template/conditional-complexity': 'warn',
  '@angular-eslint/template/no-any': 'warn',
  '@angular-eslint/template/use-track-by-function': 'warn',
  '@angular-eslint/template/alt-text': 'error',
  '@angular-eslint/template/elements-content': 'warn',
  '@angular-eslint/template/label-has-associated-control': 'warn',
  '@angular-eslint/template/valid-aria': 'error',
  '@angular-eslint/template/click-events-have-key-events': 'warn',
  '@angular-eslint/template/mouse-events-have-key-events': 'warn',
};
