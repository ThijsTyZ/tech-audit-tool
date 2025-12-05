import { type AuditAspect, type AuditContext, type AspectResult, type AuditIssue } from '../types';

interface PackageJsonScripts {
  [key: string]: string | undefined;
  prepare?: string;
}

interface PackageJson {
  husky?: unknown;
  gitHooks?: unknown;
  scripts?: PackageJsonScripts;
}

export class GitHooksAspect implements AuditAspect {
  public readonly id = 'git-hooks';
  public readonly name = 'Git Hooks';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 0;
    let summary = 'No git hooks found.';
    let details = '';

    const foundHooks: Array<string> = [];
    let hookDetails = '';

    // Check for Husky
    const hasHuskyDirectory = await context.fileExists('.husky');
    if (hasHuskyDirectory) {
      foundHooks.push('Husky');
      hookDetails += '\n**Husky Hooks:**\n';
      // Find files in .husky
      const huskyFiles = context.files.filter(
        (f) =>
          f.startsWith('.husky/') &&
          !f.includes('/_/') &&
          !f.endsWith('.gitkeep') &&
          !f.endsWith('.gitignore'),
      );

      if (huskyFiles.length === 0) {
        hookDetails += '_No active hooks found in .husky directory._\n';
      }

      for (const file of huskyFiles) {
        try {
          const content = await context.readFile(file);
          const hookName = file.replace('.husky/', '');
          hookDetails += `\n***${hookName}***:\n\`\`\`bash\n${content.trim()}\n\`\`\`\n`;
        } catch (_error) {
          hookDetails += `\n***${file}***: _Could not read content_\n`;
        }
      }
    }

    // Check for pre-commit framework
    const preCommitFile = '.pre-commit-config.yaml';
    if (await context.fileExists(preCommitFile)) {
      foundHooks.push('pre-commit');
      try {
        const content = await context.readFile(preCommitFile);
        hookDetails += `\n**pre-commit configuration**:\n\`\`\`yaml\n${content.trim()}\n\`\`\`\n`;
      } catch (_error) {
        // Ignore read errors
      }
    }

    // Check for Lefthook
    const lefthookFiles = ['lefthook.yml', 'lefthook.yaml'];
    for (const file of lefthookFiles) {
      if (await context.fileExists(file)) {
        foundHooks.push('Lefthook');
        try {
          const content = await context.readFile(file);
          hookDetails += `\n**Lefthook configuration** (${file}):\n\`\`\`yaml\n${content.trim()}\n\`\`\`\n`;
        } catch (_error) {
          // Ignore read errors
        }
        break; // Only read one
      }
    }

    // Check package.json for configuration
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as PackageJson;

      let hasPackageConfig = false;
      let packageDetails = '\n**package.json configuration:**\n';

      if (packageJson.husky) {
        hasPackageConfig = true;
        packageDetails += `\n\`husky\` field:\n\`\`\`json\n${JSON.stringify(packageJson.husky, null, 2)}\n\`\`\`\n`;
      }
      if (packageJson.gitHooks) {
        hasPackageConfig = true;
        packageDetails += `\n\`gitHooks\` field:\n\`\`\`json\n${JSON.stringify(packageJson.gitHooks, null, 2)}\n\`\`\`\n`;
      }
      if (
        packageJson.scripts &&
        packageJson.scripts.prepare &&
        packageJson.scripts.prepare.includes('husky')
      ) {
        hasPackageConfig = true;
        packageDetails += `\n\`prepare\` script: \`${packageJson.scripts.prepare}\`\n`;
      }

      if (hasPackageConfig) {
        foundHooks.push('package.json');
        hookDetails += packageDetails;
      }
    } catch (_error) {
      // Ignore error
    }

    if (foundHooks.length > 0) {
      score = 100;
      summary = `Git hooks configured using: ${foundHooks.join(', ')}.`;
      details = `Found evidence of git hooks:\n${foundHooks.map((h) => `- ${h}`).join('\n')}\n${hookDetails}`;
    } else {
      issues.push({
        severity: 'medium',
        message: 'No git hooks configuration found',
        recommendation: 'Configure git hooks (e.g., using Husky) to run checks before commit/push.',
      });
      details =
        'No .husky directory, .pre-commit-config.yaml, lefthook.yml, or relevant package.json configuration found.';
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues,
    };
  }
}
