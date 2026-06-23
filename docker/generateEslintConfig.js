#!/usr/bin/env node

const { ESLint } = require('eslint');
const fs = require('fs');
const path = require('path');

// Read configuration from environment variables
const rulesJson = process.env.ESLINT_RULES || '{}';
const templateRulesJson = process.env.ESLINT_TEMPLATE_RULES || '{}';
const ignorePatternsJson = process.env.ESLINT_IGNORE_PATTERNS || '[]';
const settingsJson = process.env.ESLINT_SETTINGS || '{}';

let rules = {};
let templateRules = {};
let ignorePatterns = [];
let settings = {};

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
  templateRules = JSON.parse(templateRulesJson);
} catch (error) {
  console.error(
    JSON.stringify({
      error: true,
      message: `Failed to parse ESLINT_TEMPLATE_RULES: ${error.message}`,
      templateRulesJson: templateRulesJson,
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

try {
  settings = JSON.parse(settingsJson);
} catch (error) {
  console.error(
    JSON.stringify({
      error: true,
      message: `Failed to parse ESLINT_SETTINGS: ${error.message}`,
      settingsJson: settingsJson,
    }),
  );
  process.exit(1);
}

const { spawn } = require('child_process');

async function runESLint() {
  const configPath = path.join('/tmp', 'generated-eslint.config.mjs');

  try {
    const subProjectPath = process.env.ESLINT_SUBPROJECT_PATH || '.';
    const workingDir = path.resolve('/project', subProjectPath);

    if (!fs.existsSync(workingDir)) {
      process.stderr.write(`[ERROR] Working directory does not exist: ${workingDir}\n`);
      process.stderr.write(
        `[DEBUG] Contents of /project:\n${fs.readdirSync('/project').join('\n')}\n`,
      );
      process.exit(1);
    }

    const hasTsConfig = fs.existsSync(path.join(workingDir, 'tsconfig.json'));
    const hasJsConfig = fs.existsSync(path.join(workingDir, 'jsconfig.json'));
    const defaultProject = hasTsConfig
      ? 'tsconfig.json'
      : hasJsConfig
        ? 'jsconfig.json'
        : undefined;

    // Create a fallback tsconfig that includes everything to ensure stray files can be parsed
    const fallbackTsConfigPath = path.join('/tmp', 'tsconfig.audit.json');
    const fallbackTsConfig = {
      compilerOptions: {
        allowJs: true,
        checkJs: true,
        noEmit: true,
        esModuleInterop: true,
        skipLibCheck: true,
        target: 'ESNext',
        module: 'ESNext',
        moduleResolution: 'node',
        jsx: 'react-jsx',
        lib: ['ESNext', 'DOM'],
      },
      include: ['/project/**/*'],
    };
    fs.writeFileSync(fallbackTsConfigPath, JSON.stringify(fallbackTsConfig, null, 2));

    process.stderr.write(`[DEBUG] Working directory: ${workingDir}\n`);
    process.stderr.write(`[DEBUG] Sub-project path: ${subProjectPath}\n`);

    const exts = '{js,cjs,mjs,ts,tsx,jsx,vue}';
    const allowDefaultProject = [
      `*.${exts}`,
      `*/*.${exts}`,
      `*/*/*.${exts}`,
      `*/*/*/*.${exts}`,
      `*/*/*/*/*.${exts}`,
      `*/*/*/*/*/*.${exts}`,
      `*/*/*/*/*/*/*.${exts}`,
      `*/*/*/*/*/*/*/*.${exts}`,
    ];

    // Resolve ignore patterns to absolute paths in the container
    // This is necessary because the config file is in /tmp, so relative patterns would be wrong
    const resolvedIgnorePatterns = ignorePatterns
      .map((pattern) => {
        if (pattern.startsWith('!') || pattern.startsWith('**/')) {
          return pattern;
        }
        // Resolve relative patterns against the working directory
        const resolved = path.resolve(workingDir, pattern);

        // If the resolved path is EQUAL to or a PARENT of workingDir, skip it
        // (e.g., if we are in apps/ui and pattern is ../../)
        if (workingDir.startsWith(resolved) && resolved !== workingDir && resolved !== '/project') {
          return null;
        }

        return resolved;
      })
      .filter(Boolean);

    // Generate the config file content
    const configContent = `
import { createRequire } from 'module';
const require = createRequire(import.meta.url);

import eslint from '/audit/node_modules/@eslint/js/src/index.js';
import tseslint from '/audit/node_modules/typescript-eslint/dist/index.js';
import noCommentedCode from '/audit/node_modules/eslint-plugin-no-commented-code/index.js';
import sonarjs from '/audit/node_modules/eslint-plugin-sonarjs/cjs/plugin.js';
import eslintPluginImport from '/audit/node_modules/eslint-plugin-import/lib/index.js';
import eslintPluginUnicorn from '/audit/node_modules/eslint-plugin-unicorn/index.js';
import eslintPluginReact from '/audit/node_modules/eslint-plugin-react/index.js';
import eslintPluginReactHooks from '/audit/node_modules/eslint-plugin-react-hooks/index.js';
import eslintPluginPromise from '/audit/node_modules/eslint-plugin-promise/index.js';
import eslintComments from '/audit/node_modules/@eslint-community/eslint-plugin-eslint-comments/index.js';
import eslintPluginDeprecate from '/audit/node_modules/eslint-plugin-deprecate/dist/index.js';
import eslintPluginVue from '/audit/node_modules/eslint-plugin-vue/lib/index.js';
import vueParser from '/audit/node_modules/vue-eslint-parser/index.js';
import angularEslint from '/audit/node_modules/@angular-eslint/eslint-plugin/dist/index.js';
import angularEslintTemplate from '/audit/node_modules/@angular-eslint/eslint-plugin-template/dist/index.js';
import * as angularTemplateParser from '/audit/node_modules/@angular-eslint/template-parser/dist/index.js';
import eslintPluginVuejsAccessibility from '/audit/node_modules/eslint-plugin-vuejs-accessibility/dist/index.js';
import eslintPluginVueScopedCss from '/audit/node_modules/eslint-plugin-vue-scoped-css/dist/index.js';
import eslintPluginJsxA11y from '/audit/node_modules/eslint-plugin-jsx-a11y/lib/index.js';
import eslintPluginBoundaries from '/audit/node_modules/eslint-plugin-boundaries/dist/index.js';
import { fixupPluginRules } from '/audit/node_modules/@eslint/compat/dist/esm/index.js';


const eslintPluginLodash = fixupPluginRules(require('/audit/node_modules/eslint-plugin-lodash/src/index.js'));
const eslintPluginYouDontNeedLodashUnder = fixupPluginRules(require('/audit/node_modules/eslint-plugin-you-dont-need-lodash-underscore/index.js'));
const eslintPluginCodeCompleteFixed = fixupPluginRules(require('/audit/node_modules/eslint-plugin-code-complete/dist/index.js').default || require('/audit/node_modules/eslint-plugin-code-complete/dist/index.js'));
const eslintPluginReactHooksFixed = fixupPluginRules(eslintPluginReactHooks);
const eslintPluginPromiseFixed = fixupPluginRules(eslintPluginPromise);
const eslintPluginDeprecateFixed = fixupPluginRules(eslintPluginDeprecate);

// Code-file globs. The base recommended configs (eslint/tseslint/sonarjs) ship
// without a 'files' restriction, so without this they would also apply their
// JS/TS rules to Angular .html templates and crash on the template AST.
const codeFileGlobs = ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs', '**/*.vue'];

export default tseslint.config(
  // Base recommended configs, scoped to code files only (never .html templates).
  { files: codeFileGlobs, extends: [eslint.configs.recommended] },
  { files: codeFileGlobs, extends: [...tseslint.configs.recommended] },
  { files: codeFileGlobs, extends: [sonarjs.configs.recommended] },

  {
    ignores: ${JSON.stringify(resolvedIgnorePatterns, null, 2)},
  },
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs', '**/*.vue'],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: 'latest',
        sourceType: 'module',
        projectService: {
          defaultProject: '${hasTsConfig ? './tsconfig.json' : fallbackTsConfigPath}',
          maximumDefaultProjectFileMatchCount_THIS_WILL_SLOW_DOWN_LINTING: 1000,
          allowDefaultProject: [
            'eslint.config.mjs',
            'src/configs/strictEslint.config.mjs',
            'docker/generateEslintConfig.js',
          ],
        },
        tsconfigRootDir: '${workingDir}',
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
    plugins: {
      // NOTE: We don't redefine 'sonarjs' or '@typescript-eslint' here to avoid collision
      // as they are already in the recommended configs above.
      'no-commented-code': noCommentedCode,
      'import': eslintPluginImport,
      'unicorn': eslintPluginUnicorn,
      'react': eslintPluginReact,
      'react-hooks': eslintPluginReactHooksFixed,
      'promise': eslintPluginPromiseFixed,
      'eslint-comments': eslintComments,
      'deprecate': eslintPluginDeprecateFixed,
      'vue': eslintPluginVue,
      '@angular-eslint': angularEslint,
      'vuejs-accessibility': eslintPluginVuejsAccessibility,
      'vue-scoped-css': eslintPluginVueScopedCss,
      'jsx-a11y': eslintPluginJsxA11y,
      'lodash': eslintPluginLodash,
      'you-dont-need-lodash-underscore': eslintPluginYouDontNeedLodashUnder,
      'code-complete': eslintPluginCodeCompleteFixed,
      'boundaries': eslintPluginBoundaries,
    },
    settings: {
      react: { version: 'detect' },
      'import/resolver': {
        typescript: {
          alwaysTryTypes: true,
          project: '${hasTsConfig ? './tsconfig.json' : fallbackTsConfigPath}',
        },
      },
      ...${JSON.stringify(settings, null, 2)},
    },
    rules: {
      ...${JSON.stringify(rules, null, 2)},
    },
  },
  {
    // Vue specific configuration
    files: ['**/*.vue'],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        parser: tseslint.parser,
        ecmaVersion: 'latest',
        sourceType: 'module',
        tsconfigRootDir: '${workingDir}',
        projectService: {
          defaultProject: '${hasTsConfig ? './tsconfig.json' : fallbackTsConfigPath}',
        },
        extraFileExtensions: ['.vue'],
        ecmaFeatures: {
          jsx: true,
        },
      },
    },
  },
  {
    // Angular HTML template configuration.
    // Templates use a dedicated parser/plugin and carry their own template rules
    // (passed via ESLINT_TEMPLATE_RULES) so they never interfere with the .ts config.
    files: ['**/*.html'],
    languageOptions: {
      parser: angularTemplateParser,
    },
    plugins: {
      '@angular-eslint/template': angularEslintTemplate,
    },
    rules: {
      ...${JSON.stringify(templateRules, null, 2)},
    },
  },
  {
    // Ensure .ts files use the TS parser even if they are matched by other configs
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: {
      parser: tseslint.parser,
    }
  }
);
`;

    fs.writeFileSync(configPath, configContent);

    // Run ESLint via CLI to support --parallel
    // We use /audit/node_modules/.bin/eslint to ensure we use the container's eslint
    const eslintPath = '/audit/node_modules/.bin/eslint';
    const args = [
      '.',
      '--config',
      configPath,
      '--format',
      'json',
      '--concurrency',
      '1',
      '--cache',
      '--cache-location',
      '/tmp/.eslintcache',
    ];

    process.stderr.write(
      `[DEBUG] Starting ESLint with ${ignorePatterns.length} ignore patterns...\n`,
    );
    process.stderr.write(`[DEBUG] Config: ${configPath}\n`);

    const startTime = Date.now();

    const child = spawn(eslintPath, args, {
      cwd: workingDir,
      env: {
        ...process.env,
        NODE_PATH: '/audit/node_modules',
        NODE_OPTIONS: '--max-old-space-size=8192',
      },
    });

    child.on('error', (err) => {
      console.error(
        JSON.stringify({
          error: true,
          message: `Failed to start ESLint: ${err.message}`,
          stack: err.stack,
        }),
      );
      process.exit(1);
    });

    // Heartbeat to show we are still alive
    const heartbeat = setInterval(() => {
      const elapsedMs = Date.now() - startTime;
      const minutes = Math.floor(elapsedMs / 60_000);
      const seconds = Math.floor((elapsedMs % 60_000) / 1000);
      const duration = `${minutes}m ${seconds}s`;

      const timeStr = new Date().toLocaleTimeString('nl-NL', { hour12: false });
      process.stderr.write(
        `[DEBUG] Audit still in progress... (${timeStr}, duration: ${duration})\n`,
      );
    }, 30_000);

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (data) => {
      stdout += data;
    });

    child.stderr.on('data', (data) => {
      const msg = data.toString();
      stderr += msg;
      // Stream stderr to the host in real-time for debugging
      process.stderr.write(msg);
    });

    child.on('close', (code, signal) => {
      clearInterval(heartbeat);
      // ESLint exit codes: 0 (no errors), 1 (errors), 2 (generic error)
      // We only want to fail if it's a generic error (code 2) or if stdout is empty
      if ((code !== 0 && code !== 1) || (!stdout && stderr) || (!stdout && !stderr)) {
        process.stderr.write(`[DEBUG] ESLint failed with code ${code} and signal ${signal}\n`);
        console.error(
          JSON.stringify({
            error: true,
            message: stderr || `ESLint exited with code ${code} and signal ${signal}`,
            stdout: stdout,
            code: code,
            signal: signal,
          }),
        );
        process.exit(1);
      }

      try {
        // ESLint might output some warnings/info before the JSON
        // We look for the first [ and last ] to extract the JSON array
        const start = stdout.indexOf('[');
        const end = stdout.lastIndexOf(']');
        if (start === -1 || end === -1) {
          throw new Error('No JSON output found');
        }
        const jsonOutput = stdout.substring(start, end + 1);
        console.log(jsonOutput);
      } catch (e) {
        console.error(
          JSON.stringify({
            error: true,
            message: `Failed to parse ESLint output: ${e.message}`,
            stdout: stdout,
            stderr: stderr,
          }),
        );
        process.exit(1);
      }
    });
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
