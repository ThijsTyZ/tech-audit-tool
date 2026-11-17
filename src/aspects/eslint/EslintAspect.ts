import { recommendedRules, reactRecommendedRules } from './RecommendedRules';
import { AspectSkippedError } from '../../core/AspectSkippedError';
import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
  type CommandResult,
} from '../../types';
import { findPackageBin } from '../../utils/toolBinaries';

interface PackageJson {
  eslintConfig?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

// Helper to normalize rule levels
function normalizeLevel(value: unknown): string {
  if (value === undefined) {
    return 'off';
  }
  if (Array.isArray(value)) {
    return normalizeLevel(value[0]);
  }
  if (value === 0 || value === 'off') {
    return 'off';
  }
  if (value === 1 || value === 'warn') {
    return 'warn';
  }
  if (value === 2 || value === 'error') {
    return 'error';
  }
  return 'off';
}

interface EslintFileResult {
  messages: Array<{ ruleId: string; severity: number; message: string }>;
  errorCount: number;
  warningCount: number;
}

/** The per-file results ESLint printed, or undefined when it did not run or printed something else. */
function parseEslintResults(result: CommandResult): Array<EslintFileResult> | undefined {
  if (result.failure !== undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(result.stdout);
    return Array.isArray(parsed) ? (parsed as Array<EslintFileResult>) : undefined;
  } catch {
    return undefined;
  }
}

export class EslintAspect implements AuditAspect {
  public readonly id = 'eslint' as AspectId;
  public readonly name = 'ESLint Configuration';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Possible eslint config files
    const configFiles = [
      '.eslintrc.js',
      '.eslintrc.json',
      '.eslintrc.yaml',
      '.eslintrc.yml',
      '.eslintrc',
      'eslint.config.js',
      'eslint.config.mjs',
    ];

    let foundConfig = false;
    for (const file of configFiles) {
      if (await context.fileExists(file)) {
        foundConfig = true;
        break;
      }
    }

    // Also check package.json for "eslintConfig"
    let packageJson: PackageJson | undefined;
    try {
      const packageContent = await context.readFile('package.json');
      packageJson = JSON.parse(packageContent) as PackageJson;
      if (packageJson.eslintConfig) {
        foundConfig = true;
      }
    } catch {
      // Ignore package.json errors here
    }

    if (!foundConfig) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'ESLint is not configured.',
        details: 'No .eslintrc.* file or eslintConfig in package.json found.',
        issues: [
          {
            severity: 'high',
            message: 'Missing ESLint configuration',
            recommendation: 'Install and configure ESLint to catch code quality issues.',
          },
        ],
      };
    }

    // The project's own ESLint, which its config and plugins are written for. Never `npx eslint`,
    // which downloads the latest ESLint when the project does not have it installed.
    const eslintBin = findPackageBin('eslint', 'eslint', context.projectRoot);
    if (eslintBin === undefined) {
      throw new AspectSkippedError(
        'ESLint is not installed in the project (no node_modules/eslint); install the dependencies to lint it',
      );
    }

    // Check for actual linting errors
    score = await this.checkLintingErrors(context, eslintBin, score, issues);

    // Check against recommended rules
    await this.checkRecommendedRules(context, eslintBin, issues, packageJson);

    // Recalculate score based on new issues (if any)
    const ruleIssues = issues.filter((issue) => issue.message.startsWith('Rule mismatch'));
    for (const issue of ruleIssues) {
      score -= issue.details?.includes("Expected 'error'") ? 2 : 1;
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length === 0
          ? 'ESLint is configured and passing.'
          : `ESLint configured, but found ${issues.length} issues.`,
      details:
        issues.length === 0
          ? 'Found ESLint configuration file and no linting issues.'
          : `Found ESLint configuration, but detected linting errors or rule mismatches.`,
      issues,
    };
  }

  private async checkLintingErrors(
    context: AuditContext,
    eslintBin: string,
    currentScore: number,
    issues: Array<AuditIssue>,
  ): Promise<number> {
    let score = currentScore;
    try {
      // Determine which files to lint
      let eslintTargetArguments: Array<string>;
      if (context.isPullRequestMode) {
        const changedFiles = await context.getChangedFiles();
        if (changedFiles.length === 0) {
          return score; // Nothing to lint
        }
        // Filter out non-JS/TS files to avoid eslint errors about unsupported extensions
        const lintableFiles = changedFiles.filter((f) => /\.(js|jsx|ts|tsx|mjs|cjs)$/.test(f));
        if (lintableFiles.length === 0) {
          return score;
        }
        eslintTargetArguments = [...lintableFiles];
      } else {
        eslintTargetArguments = ['.'];
      }

      // Pass file paths as separate arguments to avoid shell injection via file names.
      // ESLint exits with 1 when it finds errors, and prints the JSON either way.
      const result = await context.runCommand(process.execPath, [
        eslintBin,
        ...eslintTargetArguments,
        '-f',
        'json',
      ]);
      const results = parseEslintResults(result);
      if (results === undefined) {
        issues.push({
          severity: 'medium',
          message: 'Could not run ESLint',
          details: (
            result.failure ??
            (result.stderr.trim() || `Unexpected output (exit code ${String(result.exitCode)}).`)
          ).slice(0, 500),
          recommendation:
            "Make sure the project's ESLint runs (`eslint .`), then run the audit again.",
          isExecutionFailure: true,
        });
        return Math.max(0, score - 10);
      }

      score = this.processEslintResults(results, score, issues);
    } catch {
      // Listing the changed files failed; nothing to lint.
    }
    return score;
  }

  // eslint-disable-next-line class-methods-use-this
  private processEslintResults(
    results: ReadonlyArray<EslintFileResult>,
    currentScore: number,
    issues: Array<AuditIssue>,
  ): number {
    let score = currentScore;
    let errorCount = 0;
    let warningCount = 0;
    const ruleCounts: Record<string, number> = {};

    for (const fileResult of results) {
      errorCount += fileResult.errorCount;
      warningCount += fileResult.warningCount;

      for (const message of fileResult.messages) {
        if (message.ruleId) {
          ruleCounts[message.ruleId] = (ruleCounts[message.ruleId] ?? 0) + 1;
        }
      }
    }

    if (errorCount > 0 || warningCount > 0) {
      const totalDeduction = Math.min(30, errorCount * 2 + warningCount);
      score -= totalDeduction;

      score = Math.max(0, score);

      // Sort rules by frequency
      const sortedRules = Object.entries(ruleCounts)
        .toSorted(([, a], [, b]) => b - a)
        .slice(0, 5)
        .map(([rule, count]) => `- ${rule}: ${count} occurrences`);

      issues.push({
        severity: 'medium',
        message: 'ESLint issues found',
        details: `Found ${errorCount} errors and ${warningCount} warnings.\n\nTop 5 Violations:\n${sortedRules.join('\n')}`,
        recommendation: 'Fix the ESLint issues in the project.',
      });
    }
    return score;
  }

  // eslint-disable-next-line class-methods-use-this
  private async checkRecommendedRules(
    context: AuditContext,
    eslintBin: string,
    issues: Array<AuditIssue>,
    packageJson?: PackageJson,
  ): Promise<void> {
    try {
      // Get effective config for a representative file (e.g., src/index.ts or src/App.tsx)
      // We try to guess a file that likely exists
      const testFiles = [
        'src/index.ts',
        'src/main.ts',
        'src/App.tsx',
        'src/index.tsx',
        'src/bin/cli.ts',
        'index.js',
      ];
      let targetFile = '';
      for (const file of testFiles) {
        if (await context.fileExists(file)) {
          targetFile = file;
          break;
        }
      }

      if (!targetFile) {
        // Can't run print-config reliably without a target file
        return;
      }

      const configResult = await context.runCommand(process.execPath, [
        eslintBin,
        '--print-config',
        targetFile,
      ]);
      const config = JSON.parse(configResult.stdout) as { rules?: Record<string, unknown> };
      const effectiveRules = config.rules ?? {};

      const dependencies = {
        ...packageJson?.dependencies,
        ...packageJson?.devDependencies,
      };
      // eslint-disable-next-line @typescript-eslint/prefer-nullish-coalescing
      const isReact = Boolean(dependencies['react'] || dependencies['react-dom']);

      const rulesToCheck = { ...recommendedRules };
      if (isReact) {
        Object.assign(rulesToCheck, reactRecommendedRules);
      }

      for (const [ruleName, recommendedValue] of Object.entries(rulesToCheck)) {
        const effectiveValue = effectiveRules[ruleName];
        const recommendedLevel = normalizeLevel(recommendedValue);
        const effectiveLevel = normalizeLevel(effectiveValue);

        // We only care if effective level is weaker than recommended
        // order: off < warn < error
        const strength = { off: 0, warn: 1, error: 2 };

        if (
          strength[effectiveLevel as keyof typeof strength] <
          strength[recommendedLevel as keyof typeof strength]
        ) {
          issues.push({
            severity: 'low',
            message: `Rule mismatch: ${ruleName}`,
            details: `Expected '${recommendedLevel}' but found '${effectiveLevel}'.`,
            recommendation: `Enable strict rule: "${ruleName}": ${JSON.stringify(recommendedValue)}`,
          });
        }
      }
    } catch {
      // Failed to check rules, maybe eslint --print-config failed
      // Just ignore silently or maybe log debug
    }
  }
}
