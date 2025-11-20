import { AuditAspect, AuditContext, AspectResult, AuditIssue } from '../types';

export class AIReadinessAspect implements AuditAspect {
  id = 'ai-readiness';
  name = 'AI Readiness';

  async run(context: AuditContext): Promise<AspectResult> {
    const issues: AuditIssue[] = [];
    let score = 100;
    
    const checks = [
      {
        name: 'Cursor Rules',
        files: ['.cursorrules'],
        weight: 40,
        found: false
      },
      {
        name: 'GitHub Copilot Instructions',
        files: ['.github/copilot-instructions.md', 'copilot-instructions.md'],
        weight: 30,
        found: false
      },
      {
        name: 'AI Documentation',
        files: ['docs/ai.md', 'AI.md', 'docs/AI.md'],
        weight: 30,
        found: false
      }
    ];

    const details: string[] = [];

    for (const check of checks) {
      for (const file of check.files) {
        if (await context.fileExists(file)) {
          check.found = true;
          break;
        }
      }

      if (check.found) {
        details.push(`✅ ${check.name} found.`);
      } else {
        score -= check.weight;
        details.push(`❌ ${check.name} not found.`);
        
        issues.push({
          severity: 'medium',
          message: `Missing ${check.name}`,
          recommendation: `Add ${check.files.join(' or ')} to help AI tools understand your project.`
        });
      }
    }

    // Ensure score doesn't go below 0
    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary: score === 100 ? 'Project is fully AI-ready.' : 'Project is missing some AI configuration.',
      details: details.join('\n'),
      issues
    };
  }
}
