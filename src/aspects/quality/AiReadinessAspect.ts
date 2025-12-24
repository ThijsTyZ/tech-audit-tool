import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';

interface ReadinessCheck {
  name: string;
  weight: number;
  check: (context: AuditContext) => Promise<boolean> | boolean;
  recommendation: string;
}

export class AiReadinessAspect implements AuditAspect {
  public readonly id = 'ai-readiness' as AspectId;
  public readonly name = 'AI Readiness';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;
    const details: Array<string> = [];

    const checks: Array<ReadinessCheck> = [
      {
        name: 'Cursor Configuration',
        weight: 30,
        check: async (subContext): Promise<boolean> => {
          // Check for .cursorrules file
          const hasCursorRulesFile = await subContext.fileExists('.cursorrules');
          // Check for .cursor/rules folder with content
          const hasCursorRulesFolder = subContext.files.some((file) =>
            file.startsWith('.cursor/rules/'),
          );
          return hasCursorRulesFile || hasCursorRulesFolder;
        },
        recommendation:
          'Add a .cursorrules file or a .cursor/rules/ folder with rules to guide Cursor.',
      },
      {
        name: 'AI Configuration',
        weight: 20,
        check: (subContext): boolean =>
          subContext.files.some((file) => file.startsWith('.claude/') || file.startsWith('.ai/')),
        recommendation: 'Add a .ai/ or .claude/ folder with configuration to guide AI tools.',
      },
      {
        name: 'GitHub Copilot Instructions',
        weight: 25,
        check: async (subContext): Promise<boolean> => {
          return (
            (await subContext.fileExists('.github/copilot-instructions.md')) ||
            (await subContext.fileExists('copilot-instructions.md'))
          );
        },
        recommendation: 'Add .github/copilot-instructions.md to guide GitHub Copilot.',
      },
      {
        name: 'AI Documentation',
        weight: 25,
        check: async (subContext): Promise<boolean> => {
          return (
            (await subContext.fileExists('docs/ai.md')) ||
            (await subContext.fileExists('AI.md')) ||
            (await subContext.fileExists('docs/AI.md')) ||
            (await subContext.fileExists('.ai/README.md')) ||
            (await subContext.fileExists('.ai/instructions.md'))
          );
        },
        recommendation:
          'Add an AI.md, docs/ai.md, or .ai/README.md file to document AI usage and context.',
      },
    ];

    for (const check of checks) {
      const passed = await check.check(context);

      if (passed) {
        details.push(`✅ ${check.name} found.`);
      } else {
        score -= check.weight;
        details.push(`❌ ${check.name} not found.`);

        issues.push({
          severity: 'medium',
          message: `Missing ${check.name}`,
          recommendation: check.recommendation,
        });
      }
    }

    // Ensure score doesn't go below 0
    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        score === 100 ? 'Project is fully AI-ready.' : 'Project is missing some AI configuration.',
      details: details.join('\n'),
      issues,
    };
  }
}
