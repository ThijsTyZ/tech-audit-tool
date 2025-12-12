import parser from '@typescript-eslint/parser';
import { ESLint, type Linter } from 'eslint';
import importPlugin from 'eslint-plugin-import';
import prettierPlugin from 'eslint-plugin-prettier';
import unicornPlugin from 'eslint-plugin-unicorn';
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

// Extract the expected Plugin type from Linter.Config
type EslintPlugin = NonNullable<NonNullable<Linter.Config['plugins']>['string']>;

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

    // Detect React
    let isReact = false;
    try {
      const packageContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageContent) as PackageJson;
      const deps = { ...packageJson.dependencies, ...packageJson.devDependencies };
      isReact = Boolean(deps['react'] || deps['react-dom']);
    } catch {
      // ignore
    }

    // specific strict rules
    const rules = { ...recommendedRules };
    if (isReact) {
      Object.assign(rules, reactRecommendedRules);
    }

    // Filter out rules for plugins we don't handle explicitly if needed
    const safeRules = Object.entries(rules).reduce<Record<string, unknown>>(
      (accumulator, [key, value]) => {
        if (
          key.startsWith('react/') ||
          key.startsWith('react-hooks/') ||
          key.startsWith('jsx-a11y/') ||
          key.startsWith('react-google-translate/') ||
          key.startsWith('react-refresh/')
        ) {
          return accumulator;
        }
        accumulator[key] = value;
        return accumulator;
      },
      {},
    );

    // Create a temporary empty config file to isolate our check from the project's config
    const temporaryConfigPath = path.resolve(
      __dirname,
      `temp-strict-eslint-${Date.now()}.config.mjs`,
    );
    fs.writeFileSync(temporaryConfigPath, 'export default [];');

    try {
      const eslint = new ESLint({
        // Point to empty config to ignore project's own config
        overrideConfigFile: temporaryConfigPath,
        overrideConfig: [
          {
            languageOptions: {
              parser,
              parserOptions: {
                project: './tsconfig.json', // Assume tsconfig is at root
                tsconfigRootDir: process.cwd(),
              },
              globals: {
                console: 'readonly',
                process: 'readonly',
              },
            },
            plugins: {
              '@typescript-eslint': tseslint.plugin as unknown as EslintPlugin,
              import: importPlugin as unknown as EslintPlugin,
              unicorn: unicornPlugin as unknown as EslintPlugin,
              prettier: prettierPlugin as unknown as EslintPlugin,
            },
            rules: safeRules as Linter.RulesRecord,
          },
          {
            files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
          },
        ],
        // Use default CWD (project root usually)
      });

      const results = await eslint.lintFiles(['**/*.{js,mjs,cjs,ts,mts,cts,tsx,jsx}']);

      let errorCount = 0;
      let warningCount = 0;

      for (const result of results) {
        errorCount += result.errorCount;
        warningCount += result.warningCount;

        for (const message of result.messages) {
          // Capture a few top issues
          if (issues.length < 10) {
            const relativePath = path.relative(process.cwd(), result.filePath);
            issues.push({
              severity: message.severity === 2 ? 'medium' : 'low',
              message: `[Strict] ${message.message}`,
              details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${message.line}:${message.column}`,
              recommendation: 'Fix code to adhere to strict standards.',
            });
          }
        }
      }

      // Calculate score deduction
      const totalIssues = errorCount + warningCount;
      if (totalIssues > 0) {
        // Deduction strategy: 1 point per 5 issues?
        // Max 50 points?
        const deduction = Math.min(50, Math.ceil(totalIssues / 2));
        score -= deduction;
      }

      // Summary
      if (totalIssues > issues.length) {
        issues.push({
          severity: 'low',
          message: `... and ${totalIssues - issues.length} more issues hidden.`,
          recommendation: 'Run full lint locally.',
        });
      }

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: Math.max(0, score),
        summary:
          totalIssues === 0 ? 'Passed strict audit.' : `Found ${totalIssues} strict lint issues.`,
        details: `Ran strict ESLint check using tool's recommended rules (excluding React rules due to plugin limitations).\nErrors: ${errorCount}, Warnings: ${warningCount}`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Failed to run strict ESLint check.',
        details: `Error: ${(error as Error).message}\nStack: ${(error as Error).stack}`,
        issues: [],
      };
    } finally {
      if (fs.existsSync(temporaryConfigPath)) {
        fs.unlinkSync(temporaryConfigPath);
      }
    }
  }
}
