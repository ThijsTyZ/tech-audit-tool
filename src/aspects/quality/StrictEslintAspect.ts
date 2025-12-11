import parser from '@typescript-eslint/parser';
import { ESLint, type Linter } from 'eslint';
import importPlugin from 'eslint-plugin-import';
import prettierPlugin from 'eslint-plugin-prettier';
import unicornPlugin from 'eslint-plugin-unicorn';
import path from 'path';
import tseslint from 'typescript-eslint';

import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';
import { recommendedRules, reactRecommendedRules } from '../eslint/RecommendedRules';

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
    // But we are importing unicorn, import, prettier, so we should be good.
    // We might need to handle jsx-a11y and react plugins if we don't import them?
    // We didn't import eslint-plugin-react or jsx-a11y in this file imports above!
    // If the project doesn't include them, and we try to use rules, it might warn/fail if we don't define the plugin.
    // However, we can't easily import them if they are not dependencies of *our* tool.
    // Wait, recommendedRules has 'react/...' rules.
    // If strict audit runs on a React project, we want those rules.
    // But we need the plugin definition.
    // If our tool (tech-audit-tool) doesn't have eslint-plugin-react installed, we can't load it.
    // Check package.json of the tool: it does NOT have eslint-plugin-react.
    // So we MUST filter out React/JSX rules if we can't load the plugin, otherwise ESLint will crash/complain about missing rule definition likely.

    // Actually, flat config is stricter. If rule exists but plugin not defined -> error?
    // Or just ignored?
    // Let's filter out react/jsx rules for now since we can't load the plugin (unless we install it).
    // The user asked to run "with our recommended eslint rules".
    // If we can't run react rules, we should probably mention it or fix deps.
    // BUT, I can't install deps now without user approval/instruction?
    // I will filter them out for safety to ensure the audit runs roughly.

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

    try {
      const eslint = new ESLint({
        baseConfig: {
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
        overrideConfig: {
          files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
        },
        // We use the tool's CWD to assume plugins are loadable, but we target the project CWD?
        // Actually AuditContext usually runs in project CWD.
        // So require() should find plugins from tool if tool calls require?
        // But if tool is installed globally or linked, require might fail if not careful.
        // Since we import them at top level content, they are loaded. We pass the objects. This is SAFE.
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
    }
  }
}
