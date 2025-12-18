#!/usr/bin/env node

const { ESLint } = require('eslint');
const fs = require('fs');
const path = require('path');

// Read configuration from environment variables
const rulesJson = process.env.ESLINT_RULES || '{}';
const ignorePatternsJson = process.env.ESLINT_IGNORE_PATTERNS || '[]';

let rules = {};
let ignorePatterns = [];

try {
  rules = JSON.parse(rulesJson);
} catch (error) {
  console.error(
    JSON.stringify({
      error: true,
      message: `Failed to parse ESLINT_RULES: ${error.message}`,
      rulesJson: rulesJson,
    }),
  );
  process.exit(1);
}

try {
  ignorePatterns = JSON.parse(ignorePatternsJson);
} catch (error) {
  console.error(
    JSON.stringify({
      error: true,
      message: `Failed to parse ESLINT_IGNORE_PATTERNS: ${error.message}`,
      ignorePatternsJson: ignorePatternsJson,
    }),
  );
  process.exit(1);
}

async function runESLint() {
  try {
    // Import typescript-eslint and no-commented-code plugin
    const tseslint = require('typescript-eslint');
    const noCommentedCode = require('eslint-plugin-no-commented-code');
    const sonarjs = require('eslint-plugin-sonarjs');

    // Create ESLint instance
    const eslint = new ESLint({
      cwd: '/project',
      overrideConfigFile: true,
      cache: true,
      cacheLocation: '/tmp/.eslintcache', // Use writable tmp directory for cache
      baseConfig: {
        files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs'],
        languageOptions: {
          parser: tseslint.parser,
          parserOptions: {
            ecmaVersion: 'latest',
            sourceType: 'module',
            projectService: {
              allowDefaultProject: ['*.js', '*.cjs', '*.mjs', '*.ts', '*.tsx'],
              defaultProject: 'tsconfig.json',
            },
            tsconfigRootDir: '/project',
            ecmaFeatures: {
              jsx: true,
            },
          },
        },
        plugins: {
          '@typescript-eslint': tseslint.plugin,
          'no-commented-code': noCommentedCode,
          'sonarjs': sonarjs,
        },
        rules: rules,
      },
      overrideConfig: {
        ignores: ignorePatterns,
      },
    });

    // Lint all files
    const results = await eslint.lintFiles('.');

    // Output results as JSON
    console.log(JSON.stringify(results, null, 2));
  } catch (error) {
    console.error(
      JSON.stringify({
        error: true,
        message: error.message,
        stack: error.stack,
      }),
    );
    process.exit(1);
  }
}

runESLint();
