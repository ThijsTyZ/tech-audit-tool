import { AuditAspect, AuditContext, AspectResult, AuditIssue } from '../types';

export class TypeScriptAspect implements AuditAspect {
  id = 'typescript';
  name = 'TypeScript Configuration';

  async run(context: AuditContext): Promise<AspectResult> {
    const issues: AuditIssue[] = [];
    let score = 100;
    let summary = 'TypeScript configuration looks good.';

    const tsconfigPath = 'tsconfig.json';
    const exists = await context.fileExists(tsconfigPath);

    if (!exists) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'TypeScript is not configured.',
        details: 'No tsconfig.json found in the project root.',
        issues: [{
          severity: 'critical',
          message: 'Missing tsconfig.json',
          recommendation: 'Run `tsc --init` to create a TypeScript configuration.'
        }]
      };
    }

    try {
      const content = await context.readFile(tsconfigPath);
      // Simple parse (ignoring comments for now, real impl should use a proper parser like 'typescript' or 'json5')
      // But for this basic check, we'll assume standard JSON or try/catch
      const config = JSON.parse(content);
      
      if (!config.compilerOptions?.strict) {
        score -= 50;
        issues.push({
          severity: 'high',
          message: 'Strict mode is not enabled',
          recommendation: 'Enable "strict": true in compilerOptions for better type safety.'
        });
        summary = 'TypeScript strict mode is disabled.';
      }
    } catch (e) {
      score = 0;
      issues.push({
        severity: 'critical',
        message: 'Failed to parse tsconfig.json',
        details: String(e)
      });
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details: 'Checked tsconfig.json for existence and strict mode.',
      issues
    };
  }
}
