import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';

interface PackageJson {
  prettier?: unknown;
}

export class PrettierAspect implements AuditAspect {
  public readonly id = 'prettier' as AspectId;
  public readonly name = 'Prettier Configuration';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    const score = 100;

    const configFiles = [
      '.prettierrc',
      '.prettierrc.json',
      '.prettierrc.js',
      '.prettierrc.yaml',
      '.prettierrc.yml',
      'prettier.config.js',
      'prettier.config.cjs',
    ];

    let foundConfig = false;
    for (const file of configFiles) {
      if (await context.fileExists(file)) {
        foundConfig = true;
        break;
      }
    }

    if (!foundConfig) {
      try {
        const packageContent = await context.readFile('package.json');
        const parsedPackage = JSON.parse(packageContent) as PackageJson;
        if (parsedPackage.prettier) {
          foundConfig = true;
        }
      } catch {
        // Ignore
      }
    }

    if (!foundConfig) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Prettier is not configured.',
        details: 'No .prettierrc.* file or prettier config in package.json found.',
        issues: [
          {
            severity: 'medium',
            message: 'Missing Prettier configuration',
            recommendation: 'Install and configure Prettier for consistent code formatting.',
          },
        ],
      };
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary: 'Prettier is configured.',
      details: 'Found Prettier configuration file.',
      issues,
    };
  }
}
