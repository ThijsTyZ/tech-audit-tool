import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type Severity,
  type AspectId,
} from '../../types';
import { parseAiResponse } from '../../utils/aiResponseParser';
import { fileFilters } from '../../utils/fileFilters';

interface NamingIssue {
  name: string;
  severity?: string;
  reason: string;
  improvement: string;
  location: string;
}

interface NamingAnalysisResult {
  score?: number;
  summary?: string;
  issues?: Array<NamingIssue>;
}

function isSourceCodeFile(file: string): boolean {
  return (
    (file.endsWith('.ts') ||
      file.endsWith('.tsx') ||
      file.endsWith('.js') ||
      file.endsWith('.jsx')) &&
    fileFilters.isSourceFile(file)
  );
}

export class NamingAnalysisAspect implements AuditAspect {
  public readonly id = 'naming-analysis' as AspectId;
  public readonly name = 'Naming Conventions (AI)';
  public readonly isAiPowered = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    if (!context.aiService) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Service not available.',
        details: 'Skipping naming analysis because no AI service is configured.',
        issues: [],
      };
    }

    const { codeSample, fileCount } = await this.collectCodeSample(context);

    if (!codeSample || codeSample.trim() === '') {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: context.isPullRequestMode
          ? 'No naming changes found to analyze in this PR.'
          : 'No source code found to analyze.',
        details: context.isPullRequestMode
          ? 'Could not find any .ts/.js files with diffs to analyze.'
          : 'Could not find any .ts/.js files to analyze.',
        issues: [],
      };
    }

    // 2. Construct Prompt
    const prompt = `
You are a Super Senior Technical Director and Code Reviewer known for being extremely strict about naming conventions.
Review the following code samples and critique the naming of variables, functions, classes, interfaces, and components.

Code Samples:
${codeSample}

Your Criteria:
1. **Accuracy**: Does the name perfectly describe what it does? (e.g. 'data' is bad, 'userProfile' is good).
2. **Clarity**: Is it vague? Is it confusing?
3. **Spelling**: Are there typos?
4. **No Abbreviations**: Do NOT use abbreviations (e.g. usage of 'err', 'idx', 'val' is strictly forbidden).
5. **Consistency**: Do similar things have similar names? Are conventions followed?
6. **Context**: Does the name conflict with other concepts?

Output a JSON object with this format:
{
  "score": <number 0-100, strict grading>,
  "summary": "<brief summary of naming quality>",
  "issues": [
    {
      "name": "<the bad name>",
      "severity": "critical|high|medium|low",
      "reason": "<why is it bad? be critical>",
      "improvement": "<better name suggestion>",
      "location": "<filename or context>"
    }
  ]
}

Only report names that are genuinely improvable. Do not report standard things like 'i' in loops unless used inappropriately.
Do not flag single-letter variable names used as callback parameters in inline arrow functions (e.g., \`.filter(s => ...)\`) — these are acceptable in short closures.
Do not flag well-known library convention names that are used consistently across the codebase (e.g., \`ig\` for \`ignore\` library instances, \`db\` for database clients, \`io\` for socket.io instances).
Do not flag interface or type names that accurately describe their domain concept, even if the name seems unusual.
Focus on exported functions, classes, and major variables.
Keep explanations concise to avoid response truncation.
`;

    try {
      const response = await context.aiService.generate(
        prompt,
        'You are a critical code reviewer. Output only valid JSON, no trailing commas. Keep explanations brief.',
      );

      // Use the shared utility to parse and repair the JSON response
      const result: NamingAnalysisResult = parseAiResponse<NamingAnalysisResult>(response);

      const issues: Array<AuditIssue> = (result.issues ?? []).map((issue) => ({
        severity: (issue.severity?.toLowerCase() ?? 'medium') as Severity,
        message: `Poor Naming: ${issue.name}`,
        details: `Reason: ${issue.reason}\nLocation: ${issue.location}`,
        recommendation: `Rename to: ${issue.improvement}`,
      }));

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: result.score ?? 50,
        summary: result.summary ?? 'Naming Analysis Complete',
        details: `Analyzed ${fileCount.toString()} files for naming conventions.`,
        issues,
      };
    } catch (error) {
      console.error('Naming Analysis failed', error);
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Analysis Failed',
        details: `Error: ${error instanceof Error ? error.message : String(error)}`,
        issues: [],
      };
    }
  }

  private async collectCodeSample(
    context: AuditContext,
  ): Promise<{ readonly codeSample: string; readonly fileCount: number }> {
    let sourceFiles: ReadonlyArray<string>;
    if (context.isPullRequestMode) {
      const changedFiles = await context.getChangedFiles();
      sourceFiles = changedFiles.filter((file) => isSourceCodeFile(file));
    } else {
      sourceFiles = context.files.filter((file) => isSourceCodeFile(file));
    }

    const sortedFiles = sourceFiles
      .toSorted((a: string, b: string) => b.length - a.length)
      .slice(0, 10);

    let codeSample = '';
    for (const file of sortedFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);

        const truncated = content.length > 4000 ? `${content.slice(0, 4000)}...` : content;
        codeSample += `\n--- File: ${file} ---\n${truncated}\n`;
      } catch {
        // ignore
      }
    }

    return { codeSample, fileCount: sortedFiles.length };
  }
}
