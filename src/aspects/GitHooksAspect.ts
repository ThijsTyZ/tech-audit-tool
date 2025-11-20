import { AuditAspect, AuditContext, AspectResult, AuditIssue } from '../types';

export class GitHooksAspect implements AuditAspect {
  id = 'git-hooks';
  name = 'Git Hooks';

  async run(context: AuditContext): Promise<AspectResult> {
    const issues: AuditIssue[] = [];
    let score = 0;
    let summary = 'No git hooks found.';
    let details = '';

    // Check for Husky
    const hasHuskyDir = await context.fileExists('.husky');
    const hasHuskyConfig = await context.fileExists('.huskyrc') || 
                          await context.fileExists('.huskyrc.json') || 
                          await context.fileExists('.huskyrc.js');

    // Check for pre-commit framework
    const hasPreCommitConfig = await context.fileExists('.pre-commit-config.yaml');

    // Check for Lefthook
    const hasLefthook = await context.fileExists('lefthook.yml') || await context.fileExists('lefthook.yaml');

    // Check package.json for configuration
    let hasPackageJsonConfig = false;
    try {
        const packageJsonContent = await context.readFile('package.json');
        const packageJson = JSON.parse(packageJsonContent);
        
        if (packageJson.husky || packageJson.gitHooks || (packageJson.scripts && packageJson.scripts.prepare && packageJson.scripts.prepare.includes('husky'))) {
            hasPackageJsonConfig = true;
        }
    } catch (e) {
        // Ignore error
    }

    const foundHooks = [];
    if (hasHuskyDir || hasHuskyConfig) foundHooks.push('Husky');
    if (hasPreCommitConfig) foundHooks.push('pre-commit');
    if (hasLefthook) foundHooks.push('Lefthook');
    if (hasPackageJsonConfig) foundHooks.push('package.json configuration');

    if (foundHooks.length > 0) {
        score = 100;
        summary = `Git hooks configured using: ${foundHooks.join(', ')}.`;
        details = `Found evidence of git hooks:\n${foundHooks.map(h => `- ${h}`).join('\n')}`;
    } else {
        issues.push({
            severity: 'medium',
            message: 'No git hooks configuration found',
            recommendation: 'Configure git hooks (e.g., using Husky) to run checks before commit/push.'
        });
        details = 'No .husky directory, .pre-commit-config.yaml, lefthook.yml, or relevant package.json configuration found.';
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues
    };
  }
}
