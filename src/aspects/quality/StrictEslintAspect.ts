import { ESLint } from 'eslint';
import fs from 'fs';
import path from 'path';
import tseslint from 'typescript-eslint';

import {
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { reactRecommendedRules, recommendedRules } from '../eslint/RecommendedRules';

interface PackageJson {
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export class StrictEslintAspect implements AuditAspect {
  public readonly id = 'strict-eslint';
  public readonly name = 'Strict ESLint Audit';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    try {
      // Detect React
      let isReact = false;
      try {
        const packageContent = await context.readFile('package.json');
        const packageJson = JSON.parse(packageContent) as PackageJson;
        const dependencies = { ...packageJson.dependencies, ...packageJson.devDependencies };
        isReact = Boolean(dependencies['react'] || dependencies['react-dom']);
      } catch {
        // ignore
      }

      // Combine rules
      const rules = { ...recommendedRules };
      if (isReact) {
        Object.assign(rules, reactRecommendedRules);
      }

      // List of type-aware rules that require parserOptions.project
      const typeAwareRules = [
        '@typescript-eslint/await-thenable',
        '@typescript-eslint/no-base-to-string',
        '@typescript-eslint/no-confusing-void-expression',
        '@typescript-eslint/no-floating-promises',
        '@typescript-eslint/no-misused-promises',
        '@typescript-eslint/no-unnecessary-boolean-literal-compare',
        '@typescript-eslint/no-unnecessary-condition',
        '@typescript-eslint/no-unnecessary-template-expression',
        '@typescript-eslint/no-unnecessary-type-arguments',
        '@typescript-eslint/no-unnecessary-type-assertion',
        '@typescript-eslint/no-unsafe-argument',
        '@typescript-eslint/no-unsafe-assignment',
        '@typescript-eslint/no-unsafe-call',
        '@typescript-eslint/no-unsafe-enum-comparison',
        '@typescript-eslint/no-unsafe-member-access',
        '@typescript-eslint/no-unsafe-return',
        '@typescript-eslint/non-nullable-type-assertion-style',
        '@typescript-eslint/prefer-includes',
        '@typescript-eslint/prefer-nullish-coalescing',
        '@typescript-eslint/prefer-readonly',
        '@typescript-eslint/prefer-reduce-type-parameter',
        '@typescript-eslint/prefer-regexp-exec',
        '@typescript-eslint/prefer-string-starts-ends-with',
        '@typescript-eslint/require-array-sort-compare',
        '@typescript-eslint/require-await',
        '@typescript-eslint/restrict-plus-operands',
        '@typescript-eslint/restrict-template-expressions',
        '@typescript-eslint/unbound-method',
      ];

      // Filter out rules for plugins we don't handle AND type-aware rules
      const safeRules = Object.entries(rules).reduce<Record<string, unknown>>(
        (accumulator, [key, value]) => {
          if (
            key.startsWith('react/') ||
            key.startsWith('react-hooks/') ||
            key.startsWith('jsx-a11y/') ||
            key.startsWith('react-google-translate/') ||
            key.startsWith('react-refresh/') ||
            key.startsWith('import/') ||
            key.startsWith('unicorn/') ||
            key.startsWith('prettier/') ||
            typeAwareRules.includes(key)
          ) {
            return accumulator;
          }
          accumulator[key] = value;
          return accumulator;
        },
        {},
      );

      // Read .gitignore patterns
      let gitignorePatterns: Array<string> = [];
      try {
        const gitignorePath = path.join(context.projectRoot, '.gitignore');
        if (fs.existsSync(gitignorePath)) {
          const gitignoreContent = fs.readFileSync(gitignorePath, 'utf-8');
          gitignorePatterns = gitignoreContent
            .split('\n')
            .map((line) => line.trim())
            .filter((line) => line && !line.startsWith('#') && !line.startsWith('!'));
        }
      } catch {
        // .gitignore doesn't exist or can't be read, that's okay
      }

      // Default ignore patterns
      const defaultIgnorePatterns = [
        '**/node_modules/**',
        '**/dist/**',
        '**/build/**',
        '**/coverage/**',
        '**/.next/**',
        '**/out/**',
        '**/.cache/**',
        '**/.turbo/**',
        '**/.vercel/**',
        '**/public/build/**',
        '**/.storybook/**',
        '**/.vscode/**',
        '**/.idea/**',
        '**/.github/**',
        '**/.husky/**',
        '**/.git/**',
        '**/__mocks__/**',
        '**/__tests__/**',
        '**/__snapshots__/**',
        '**/*.test.ts',
        '**/*.test.tsx',
        '**/*.test.js',
        '**/*.test.jsx',
        '**/*.spec.ts',
        '**/*.spec.tsx',
        '**/*.spec.js',
        '**/*.spec.jsx',
        '**/*.min.js',
        '**/*.bundle.js',
      ];

      // Merge patterns
      const allIgnorePatterns = [...new Set([...defaultIgnorePatterns, ...gitignorePatterns])];

      // Create ESLint instance with programmatic API
      const eslint = new ESLint({
        cwd: context.projectRoot,
        baseConfig: {
          files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx', '**/*.mjs', '**/*.cjs'],
          languageOptions: {
            parser: tseslint.parser,
            parserOptions: {
              ecmaVersion: 'latest',
              sourceType: 'module',
              ecmaFeatures: {
                jsx: true,
              },
            },
          },
          plugins: {
            '@typescript-eslint': tseslint.plugin,
          },
          rules: safeRules,
        },
        overrideConfig: {
          ignorePatterns: allIgnorePatterns,
        },
        useEslintrc: false,
      });

      // Lint all files
      const results = await eslint.lintFiles('.');

      // Process results
      let errorCount = 0;
      let warningCount = 0;

      for (const result of results) {
        errorCount += result.errorCount;
        warningCount += result.warningCount;

        for (const message of result.messages) {
          const relativePath = path.relative(context.projectRoot, result.filePath);

          // Try to read the source line
          let sourceLine = '';
          try {
            const fileContent = fs.readFileSync(result.filePath, 'utf-8');
            const lines = fileContent.split('\n');
            if (message.line > 0 && message.line <= lines.length) {
              sourceLine = lines[message.line - 1]?.trim() || '';
            }
          } catch {
            // If we can't read the file, that's okay
          }

          const sourceLineInfo = sourceLine ? `\nCode: ${sourceLine}` : '';

          issues.push({
            severity: message.severity === 2 ? 'medium' : 'low',
            message: `[Strict] ${message.message}`,
            details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${message.line}:${message.column}${sourceLineInfo}`,
            recommendation: 'Fix code to adhere to strict standards.',
          });
        }
      }

      // Calculate score deduction
      const totalIssues = errorCount + warningCount;
      if (totalIssues > 0) {
        const deduction = Math.min(100, totalIssues * 2);
        score = Math.max(0, score - deduction);
      }

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: Math.max(0, score),
        summary:
          totalIssues === 0 ? 'Passed strict audit.' : `Found ${totalIssues} strict lint issues.`,
        details: `Ran strict ESLint check using programmatic API with tool's recommended rules.\\nErrors: ${errorCount}, Warnings: ${warningCount}`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Failed to run strict ESLint check.',
        details: `Error: ${(error as Error).message}\\nStack: ${(error as Error).stack}`,
        issues: [],
      };
    }
  }
}
