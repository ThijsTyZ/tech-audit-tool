import { execSync } from 'child_process';
import fs from 'fs';
import path from 'path';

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

interface EslintMessage {
  ruleId: string | null;
  severity: number;
  message: string;
  line: number;
  column: number;
}

interface EslintResult {
  filePath: string;
  messages: Array<EslintMessage>;
  errorCount: number;
  warningCount: number;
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

    // Collect strict rules
    const rules = { ...recommendedRules };
    if (isReact) {
      Object.assign(rules, reactRecommendedRules);
    }

    // Filter out rules for plugins we don't handle
    // Only keep @typescript-eslint rules and native ESLint rules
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
          key.startsWith('prettier/')
        ) {
          return accumulator;
        }
        accumulator[key] = value;
        return accumulator;
      },
      {},
    );

    // Create a temporary ESLint flat config file
    const temporaryConfigPath = path.join(
      process.cwd(),
      `eslint.config.strict-audit-${Date.now()}.mjs`,
    );

    const configContent = `
import tseslint from 'typescript-eslint';

export default [
  {
    files: ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'],
    languageOptions: {
      parser: (await import('@typescript-eslint/parser')).default,
      parserOptions: {
        project: './tsconfig.json',
        tsconfigRootDir: process.cwd(),
      },
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
    },
    rules: ${JSON.stringify(safeRules, null, 2)},
  },
];
`;

    fs.writeFileSync(temporaryConfigPath, configContent);

    try {
      // Read .gitignore file if it exists and parse ignore patterns
      let gitignorePatterns: Array<string> = [];
      try {
        const gitignoreContent = await context.readFile('.gitignore');
        gitignorePatterns = gitignoreContent
          .split('\n')
          .map((line) => line.trim())
          .filter((line) => line && !line.startsWith('#')) // Remove empty lines and comments
          .filter((line) => !line.startsWith('!')); // Remove negation patterns (ESLint doesn't support them well)
      } catch {
        // .gitignore doesn't exist or can't be read, that's okay
      }

      // Default ignore patterns for common build/generated folders
      const defaultIgnorePatterns = [
        'dist',
        'build',
        'coverage',
        'node_modules',
        '.next',
        'out',
        '.cache',
        '.turbo',
        '.vercel',
        'public/build',
        '*.min.js',
        '*.bundle.js',
      ];

      // Merge gitignore patterns with defaults, removing duplicates
      const allIgnorePatterns = [...new Set([...defaultIgnorePatterns, ...gitignorePatterns])];

      const ignoreFlags = allIgnorePatterns
        .map((pattern) => `--ignore-pattern "${pattern}"`)
        .join(' ');
      const eslintCommand = `npx eslint --config ${temporaryConfigPath} ${ignoreFlags} --format json "**/*.{js,mjs,cjs,ts,mts,cts,tsx,jsx}" 2>&1 || true`;

      let output: string;
      try {
        output = execSync(eslintCommand, {
          cwd: process.cwd(),
          encoding: 'utf-8',
          maxBuffer: 10 * 1024 * 1024, // 10MB buffer
        });
      } catch (error) {
        // execSync throws on non-zero exit, but we want the output anyway
        output = (error as { stdout?: string }).stdout || '';
      }

      // Try to parse JSON output
      let results: Array<EslintResult> = [];
      try {
        // Find JSON in output (might have other text before/after)
        const jsonMatch = /\[[\s\S]*\]/.exec(output);
        if (jsonMatch) {
          results = JSON.parse(jsonMatch[0]) as Array<EslintResult>;
        }
      } catch {
        // If parsing fails, return error
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 0,
          summary: 'Failed to parse ESLint output.',
          details: `ESLint command output:\n${output.slice(0, 1000)}`,
          issues: [],
        };
      }

      let errorCount = 0;
      let warningCount = 0;

      for (const result of results) {
        errorCount += result.errorCount;
        warningCount += result.warningCount;

        for (const message of result.messages) {
          // Capture a few top issues
          if (issues.length < 10) {
            const relativePath = path.relative(process.cwd(), result.filePath);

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
      }

      // Calculate score deduction
      const totalIssues = errorCount + warningCount;
      if (totalIssues > 0) {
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
        details: `Ran strict ESLint check using subprocess approach with tool's recommended rules.\\nErrors: ${errorCount}, Warnings: ${warningCount}`,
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
    } finally {
      // Clean up temporary config file
      if (fs.existsSync(temporaryConfigPath)) {
        fs.unlinkSync(temporaryConfigPath);
      }
    }
  }
}
