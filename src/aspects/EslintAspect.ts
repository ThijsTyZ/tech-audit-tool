import { AuditAspect, AuditContext, AspectResult, AuditIssue } from '../types';

export class EslintAspect implements AuditAspect {
  id = 'eslint';
  name = 'ESLint Configuration';

  async run(context: AuditContext): Promise<AspectResult> {
    const issues: AuditIssue[] = [];
    let score = 100;
    
    // Possible eslint config files
    const configFiles = [
      '.eslintrc.js',
      '.eslintrc.json',
      '.eslintrc.yaml',
      '.eslintrc.yml',
      '.eslintrc',
      'eslint.config.js', // Flat config
      'eslint.config.mjs'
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
        const pkgContent = await context.readFile('package.json');
        const pkg = JSON.parse(pkgContent);
        if (pkg.eslintConfig) {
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
        issues: [{
          severity: 'high',
          message: 'Missing ESLint configuration',
          recommendation: 'Install and configure ESLint to catch code quality issues.'
        }]
      };
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary: 'ESLint is configured.',
      details: 'Found ESLint configuration file.',
      issues
    };
  }
}
