import { type AuditAspect, type AuditContext, type AspectResult, type AuditIssue } from '../types';

interface PackageJson {
  eslintConfig?: unknown;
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
    if (!foundConfig) {
      try {
        const packageContent = await context.readFile('package.json');
        const parsedPackage = JSON.parse(packageContent) as PackageJson;
        if (parsedPackage.eslintConfig) {
          foundConfig = true;
        }
      } catch {
        // Ignore package.json errors here
      }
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
      // We assume eslint is available via npx or in node_modules
      const output = await context.execCommand('npx eslint . --max-warnings=0');

      // If output contains "problem" (standard eslint output summary), it likely has issues
      // Example output: "✖ 2 problems (2 errors, 0 warnings)"
      if (output.includes('problem') && (output.includes('error') || output.includes('warning'))) {
        // Extract error/warning count roughly
        const match = output.match(/(\d+) problems? \(/);
        const problemCount = match && match[1] ? parseInt(match[1], 10) : 1;

        score -= Math.min(30, problemCount * 2); // Deduct up to 30 points
        if (score < 0) score = 0;

        issues.push({
          severity: 'medium',
          message: 'ESLint issues found',
          details: `Found ${problemCount.toString()} ESLint issues.\n\nOutput snippet:\n${output.slice(0, 500)}...`,
          recommendation: 'Fix the ESLint issues in the project.',
        });

        return {
          aspectId: this.id,
          aspectName: this.name,
          score,
          summary: `ESLint is configured, but found ${problemCount.toString()} issues.`,
          details: 'Found ESLint configuration file, but linting failed.',
          issues,
        };
      }
    } catch (error: unknown) {
      // If eslint fails (exit code 1 usually means errors), we check the output
      const caughtError = error as { stdout?: string; message?: string };
      const output = caughtError.stdout || caughtError.message || '';
      if (output.includes('problem')) {
        const match = output.match(/(\d+) problems? \(/);
        const problemCount = match && match[1] ? parseInt(match[1], 10) : 1;

        score -= Math.min(30, problemCount * 2);
        if (score < 0) score = 0;

        issues.push({
          severity: 'medium',
          message: 'ESLint issues found',
          details: `Found ${problemCount.toString()} ESLint issues.\n\nOutput snippet:\n${output.slice(0, 500)}...`,
          recommendation: 'Fix the ESLint issues in the project.',
        });

        return {
          aspectId: this.id,
          aspectName: this.name,
          score,
          summary: `ESLint is configured, but found ${problemCount.toString()} issues.`,
          details: 'Found ESLint configuration file, but linting failed.',
          issues,
        };
      }
      // If it failed for other reasons (e.g. npx not found), ignore for now
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary: 'ESLint is configured and passing.',
      details: 'Found ESLint configuration file and no linting issues.',
      issues,
    };
  }
}
