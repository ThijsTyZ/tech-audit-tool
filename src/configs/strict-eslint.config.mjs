import eslint from '@eslint/js';
import tseslint from 'typescript-eslint';
import unicorn from 'eslint-plugin-unicorn';

export default tseslint.config(
  eslint.configs.recommended,
  ...tseslint.configs.strict,
  ...tseslint.configs.stylistic,
  unicorn.configs['flat/recommended'],
  {
    rules: {
      'no-console': 'warn',
      'unicorn/filename-case': [
        'error',
        {
          case: 'camelCase',
          ignore: ['\\.tsx$'],
        },
      ],
      '@typescript-eslint/explicit-function-return-type': 'warn',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
      ignores: ['**/node_modules/**', '**/dist/**', '**/build/**', '**/.git/**']
  }
);
