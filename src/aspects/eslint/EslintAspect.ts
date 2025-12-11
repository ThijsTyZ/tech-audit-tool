import { recommendedRules, reactRecommendedRules } from './RecommendedRules';
import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
} from '../../types';

interface PackageJson {
  eslintConfig?: unknown;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
}

export class EslintAspect implements AuditAspect {
  public readonly id = 'eslint';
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
      'eslint.config.js', // Flat config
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

    // Check for actual linting errors
    try {
      // We use --max-warnings=0 to treat warnings as errors for the purpose of the check,
      // or we just parse the output. Let's just run it and see what happens.
      // We use a formatter (json) to parse reliably if possible, but standard human readable is fine too if regex is robust.
      // Let's stick to standard output parsing for now as we did before, but safer.
      const output = await context.execCommand('npx eslint .');

      // Check for "problem" summary line: "✖ 5 problems (2 errors, 3 warnings)"
      if (output.includes('problem')) {
        const errorMatch = /(\d+) errors?/.exec(output);
        const warningMatch = /(\d+) warnings?/.exec(output);

        const errorCount = errorMatch?.[1] ? parseInt(errorMatch[1], 10) : 0;
        const warningCount = warningMatch?.[1] ? parseInt(warningMatch[1], 10) : 0;

        const totalDeduction = Math.min(30, errorCount * 2 + warningCount);
        score -= totalDeduction;

        if (score < 0) score = 0;

        issues.push({
          severity: 'medium',
          message: 'ESLint issues found',
          details: `Found ${errorCount} errors and ${warningCount} warnings.\n\nOutput snippet:\n${output.slice(0, 500)}...`,
          recommendation: 'Fix the ESLint issues in the project.',
        });
      }
    } catch (error: unknown) {
      // If eslint fails (exit code 1 usually means errors), we check the output
      const caughtError = error as { stdout?: string; message?: string };
      const output = caughtError.stdout || caughtError.message || '';

      if (output.includes('problem')) {
        const errorMatch = /(\d+) errors?/.exec(output);
        const warningMatch = /(\d+) warnings?/.exec(output);

        const errorCount = errorMatch?.[1] ? parseInt(errorMatch[1], 10) : 0;
        const warningCount = warningMatch?.[1] ? parseInt(warningMatch[1], 10) : 0;

        const totalDeduction = Math.min(30, errorCount * 2 + warningCount);
        score -= totalDeduction;

        if (score < 0) score = 0;

        issues.push({
          severity: 'medium',
          message: 'ESLint issues found',
          details: `Found ${errorCount} errors and ${warningCount} warnings.\n\nOutput snippet:\n${output.slice(0, 500)}...`,
          recommendation: 'Fix the ESLint issues in the project.',
        });
      }
    }

    // Check against recommended rules
    await this.checkRecommendedRules(context, issues, packageJson);

    // Recalculate score based on new issues (if any)
    // We already added issues for rule mismatches in checkRecommendedRules, but we didn't deduct score yet.
    // Actually, let's filter them out here and deduct based on their severity/recommendation.
    // The previous implementation added them to 'issues' but deducted score blindly: 2 per issue.
    // Now we want to inspect the rule type.

    // Optimization: We can just let checkRecommendedRules return the deduction amount?
    // Or simpler: Iterate over issues that start with "Rule mismatch" and parse detail?
    // Better: Helper function checkRecommendedRules returns score deduction.
    // But checkRecommendedRules signature is void currently.

    // Let's iterate issues. Ideally checkRecommendedRules attaches metadata.
    // We can use the 'details' or look up the rule again? No, looking up is hard.
    // Let's peek at the message or details.

    const ruleIssues = issues.filter((issue) => issue.message.startsWith('Rule mismatch'));
    for (const issue of ruleIssues) {
      // We know we put "Enable strict rule: "ruleName": "error"/"warn"" in recommendation,
      // OR we can rely on the fact that we set the *severity* of the issue itself?
      // Currently we set severity: 'low' for all mismatches.

      // Let's parse the recommendation or just check the rule map again?
      // Checking rule map again is safer if we have valid rule names in message.
      // Message: "Rule mismatch: rule-name"
      // const ruleName = issue.message.replace('Rule mismatch: ', '');

      // Find expected severity from our recommendedRules map?
      // We have to reconstruct rulesToCheck to be sure (react vs non-react).
      // This is getting duplicated logic.

      // Alternative: Update checkRecommendedRules to return the calculated penalty.
      // I cannot easily change the signature in this replace block without changing the interface usage if it's external?
      // It's a private method, so I can change it. But I am editing a block inside run().

      // Let's try to infer from the text in the issue we created?
      // In checkRecommendedRules, I will update it to include the expected level in the issue text clearly.
      // It says: "Expected 'error' but found 'warn'".
      // Regex time.
      if (issue.details?.includes("Expected 'error'")) {
        score -= 2;
      } else {
        score -= 1; // "Expected 'warn'"
      }
    }

    if (score < 0) score = 0;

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

  private async checkRecommendedRules(
    context: AuditContext,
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

      const configOutput = await context.execCommand(`npx eslint --print-config ${targetFile}`);
      const config = JSON.parse(configOutput) as { rules?: Record<string, unknown> };
      const effectiveRules = config.rules || {};

      const dependencies = {
        ...(packageJson?.dependencies || {}),
        ...(packageJson?.devDependencies || {}),
      };
      const isReact = Boolean(dependencies['react'] || dependencies['react-dom']);

      const rulesToCheck = { ...recommendedRules };
      if (isReact) {
        Object.assign(rulesToCheck, reactRecommendedRules);
      }

      for (const [ruleName, recommendedValue] of Object.entries(rulesToCheck)) {
        const effectiveValue = effectiveRules[ruleName];

        // Normalize rule values for comparison
        // ESLint rules can be "off", "warn", "error", 0, 1, 2, or [level, options]
        const normalizeLevel = (value: unknown): string => {
          if (value === undefined) return 'off';
          if (Array.isArray(value)) return normalizeLevel(value[0]);
          if (value === 0 || value === 'off') return 'off';
          if (value === 1 || value === 'warn') return 'warn';
          if (value === 2 || value === 'error') return 'error';
          return 'off';
        };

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
            severity: 'low', // Mark as low for now to avoid failing audits too aggressively
            message: `Rule mismatch: ${ruleName}`,
            details: `Expected '${recommendedLevel}' but found '${effectiveLevel}'.`,
            recommendation: `Enable strict rule: "${ruleName}": ${JSON.stringify(recommendedValue)}`,
          });
        }
      }
    } catch (_error) {
      // Failed to check rules, maybe eslint --print-config failed
      // Just ignore silently or maybe log debug
    }
  }
}
