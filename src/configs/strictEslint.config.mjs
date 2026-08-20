import eslint from '@eslint/js';
import unicorn from 'eslint-plugin-unicorn';
import tseslint from 'typescript-eslint';

// eslint-disable-next-line import/no-default-export
export default [
  eslint.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  unicorn.configs.recommended,
  {
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      'no-console': 'warn',
      'unicorn/filename-case': [
        'error',
        {
          case: 'camelCase',
          ignore: [String.raw`\.tsx$`],
        },
      ],
      '@typescript-eslint/explicit-function-return-type': 'warn',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  {
    ignores: [
      '**/node_modules/**',
      '**/dist/**',
      '**/build/**',
      '**/coverage/**',
      '**/.git/**',
      '**/.angular/**',
      '**/.next/**',
      '**/.nuxt/**',
      '**/.output/**',
      '**/.svelte-kit/**',
      '**/.docusaurus/**',
      '**/.astro/**',
      '**/.cache/**',
      '**/.turbo/**',
      '**/.vercel/**',
      '**/.temp/**',
      '**/.tmp/**',
    ],
  },
];
