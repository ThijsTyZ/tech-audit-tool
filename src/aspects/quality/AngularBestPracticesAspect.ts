import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { parseAiResponse } from '../../utils/aiResponseParser';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';

interface AiInsight {
  readonly severity?: string | undefined;
  readonly message?: string | undefined;
  readonly filePath?: string | undefined;
  readonly recommendation?: string | undefined;
}

interface AiInsightsResponse {
  readonly insights?: ReadonlyArray<AiInsight> | undefined;
}

const maxFilesForAi = 12;
const maxSnippetLength = 1500;
const validSeverities: ReadonlySet<Severity> = new Set([
  'info',
  'low',
  'medium',
  'high',
  'critical',
]);

export class AngularBestPracticesAspect implements AuditAspect {
  public readonly id = 'angular-best-practices' as AspectId;
  public readonly name = 'Angular Best Practices';
  public readonly aiMode = 'optional' as const;

  public async run(context: AuditContext): Promise<AspectResult> {
    const isAngularProject = await this.detectAngular(context);
    if (!isAngularProject) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'Angular not found in this project. Skipping analysis.',
        details: 'Neither @angular/core dependency nor Angular-specific files were found.',
        issues: [],
      };
    }

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, ['.ts']);
    const angularFiles = sourceFiles.filter(
      (file) =>
        file.endsWith('.component.ts') ||
        file.endsWith('.service.ts') ||
        file.endsWith('.directive.ts'),
    );

    const issues: Array<AuditIssue> = [];
    const fileContents: Array<{ readonly filePath: string; readonly content: string }> = [];

    for (const file of angularFiles) {
      let content: string;
      try {
        content = await context.readFile(file);
      } catch {
        continue;
      }
      fileContents.push({ filePath: file, content });
      issues.push(...this.checkStaticPatterns(file, content));
    }

    let aiInsights = '';
    if (context.aiService && fileContents.length > 0) {
      const aiIssues = await this.runAiAnalysis(context, fileContents);
      issues.push(...aiIssues.issues);
      aiInsights = aiIssues.summary;
    }

    const score = Math.max(0, 100 - issues.length * 5);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length === 0
          ? 'No Angular best-practice issues found.'
          : `Found ${issues.length.toString()} Angular best-practice issue(s).`,
      details: this.formatDetails(angularFiles.length, issues, aiInsights),
      issues,
    };
  }

  private checkStaticPatterns(filePath: string, content: string): ReadonlyArray<AuditIssue> {
    const issues: Array<AuditIssue> = [];
    const lines = content.split('\n');

    const hasSubscribe = content.includes('.subscribe(');
    const hasCleanup =
      content.includes('takeUntilDestroyed') ||
      content.includes('takeUntil(') ||
      content.includes('ngOnDestroy') ||
      content.includes('| async');

    if (filePath.endsWith('.component.ts')) {
      if (hasSubscribe && !hasCleanup) {
        const lineIndex = lines.findIndex((text) => text.includes('.subscribe('));
        const lineNumber = lineIndex === -1 ? {} : { line: lineIndex + 1 };
        issues.push({
          severity: 'medium',
          message: 'Observable subscription without visible cleanup (possible memory leak).',
          filePath,
          ...lineNumber,
          recommendation:
            'Use the async pipe, takeUntilDestroyed(), or unsubscribe in ngOnDestroy().',
        });
      }

      if (content.includes('@Component') && !content.includes('ChangeDetectionStrategy.OnPush')) {
        issues.push({
          severity: 'low',
          message: 'Component does not use OnPush change detection.',
          filePath,
          recommendation:
            'Prefer ChangeDetectionStrategy.OnPush for better performance where applicable.',
        });
      }
    }

    return issues;
  }

  private async runAiAnalysis(
    context: AuditContext,
    fileContents: ReadonlyArray<{ readonly filePath: string; readonly content: string }>,
  ): Promise<{ readonly issues: ReadonlyArray<AuditIssue>; readonly summary: string }> {
    const aiService = context.aiService;
    if (!aiService) {
      return { issues: [], summary: '' };
    }

    const selected = fileContents.slice(0, maxFilesForAi);
    const snippets = selected
      .map(({ filePath, content }) => `--- ${filePath} ---\n${content.slice(0, maxSnippetLength)}`)
      .join('\n\n');

    const prompt = `You are reviewing Angular source files for framework-specific best practices. Focus on: RxJS subscription management and memory leaks, change detection strategy, standalone components vs NgModules, dependency injection patterns, and lazy loading.

Files:
${snippets}

Output a JSON object listing concrete issues:
{
  "insights": [
    {
      "severity": "info|low|medium|high|critical",
      "message": "<concise problem statement>",
      "filePath": "<the file path from the headers above>",
      "recommendation": "<concrete fix>"
    }
  ]
}
Only report real, actionable Angular issues. Return an empty array if none.`;

    try {
      const response = await aiService.generate(
        prompt,
        'You are an automated Angular code analysis tool. Output only valid JSON. No markdown code blocks.',
      );
      const parsed = parseAiResponse<AiInsightsResponse>(response);
      const insights = parsed.insights ?? [];
      const issues: Array<AuditIssue> = [];
      for (const insight of insights) {
        if (!insight.message) continue;
        issues.push({
          severity: this.normalizeSeverity(insight.severity),
          message: `[AI] ${insight.message}`,
          ...(insight.filePath ? { filePath: insight.filePath } : {}),
          ...(insight.recommendation ? { recommendation: insight.recommendation } : {}),
        });
      }
      return {
        issues,
        summary:
          issues.length === 0
            ? 'AI review found no additional Angular issues.'
            : `AI review surfaced ${issues.length.toString()} additional issue(s).`,
      };
    } catch {
      return { issues: [], summary: '' };
    }
  }

  private normalizeSeverity(severity?: string): Severity {
    const candidate = (severity ?? '').toLowerCase() as Severity;
    return validSeverities.has(candidate) ? candidate : 'low';
  }

  private formatDetails(
    fileCount: number,
    issues: ReadonlyArray<AuditIssue>,
    aiInsights: string,
  ): string {
    const lines: Array<string> = [
      `Analyzed ${fileCount.toString()} Angular component/service/directive file(s).`,
    ];
    if (aiInsights) {
      lines.push(aiInsights);
    }
    if (issues.length === 0) {
      lines.push('No Angular anti-patterns detected.');
    }
    return lines.join('\n');
  }

  private async detectAngular(context: AuditContext): Promise<boolean> {
    const hasAngularFiles = context.files.some(
      (file) => file.endsWith('.component.ts') || file === 'angular.json',
    );
    if (hasAngularFiles) return true;

    try {
      if (await context.fileExists('package.json')) {
        const content = await context.readFile('package.json');
        const packageData = JSON.parse(content) as {
          dependencies?: Record<string, string>;
          devDependencies?: Record<string, string>;
        };
        const hasAngularDep = Boolean(
          packageData.dependencies?.['@angular/core'] ||
          packageData.devDependencies?.['@angular/core'],
        );
        if (hasAngularDep) return true;
      }
    } catch {
      // Ignore
    }

    return false;
  }
}
