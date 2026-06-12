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
import { buildPullRequestPromptContext } from '../../utils/promptContext';

interface NamingIssue {
  name: string;
  severity?: string;
  reason: string;
  improvement: string;
  filePath?: string;
  line?: number;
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
  public readonly aiMode = 'required' as const;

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

    const { codeSample, fileCount, files } = await this.collectCodeSample(context);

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
${buildPullRequestPromptContext(context)}You are a Super Senior Technical Director and Code Reviewer known for being extremely strict about naming conventions.
Review the following code samples and critique the naming of variables, functions, classes, interfaces, and components.

Code Samples:
${codeSample}

Your Criteria:
1. **Accuracy**: Does the name perfectly describe what it does? (e.g. 'data' is bad, 'userProfile' is good).
2. **Clarity**: Is it vague? Is it confusing?
3. **Spelling**: Are there typos?
4. **No Abbreviations**: Do NOT use abbreviations (e.g. usage of 'err', 'idx', 'val' is strictly forbidden). Exceptions: single-letter loop counters (e.g. 'i', 'j'), single-letter callback parameters in short inline arrow functions (e.g. \`.filter(s => ...)\`), and well-known library conventions used consistently across the codebase (e.g. 'ig' for ignore library instances, 'db' for database clients, 'io' for socket.io instances).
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
      "filePath": "<the exact path from the '--- File: ... ---' header the name appears in>",
      "line": <1-based line number where the name is declared, omit if not certain>
    }
  ]
}

Only report names that are genuinely improvable.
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

      const knownFiles = new Set(files);
      const issues: Array<AuditIssue> = (result.issues ?? []).map((issue) => {
        // Only accept file references the AI actually saw, to avoid posting bogus paths
        let filePath: string | undefined;
        if (issue.filePath !== undefined && knownFiles.has(issue.filePath)) {
          filePath = issue.filePath;
        }
        let line: number | undefined;
        if (filePath !== undefined && typeof issue.line === 'number' && issue.line > 0) {
          line = Math.floor(issue.line);
        }

        return {
          severity: (issue.severity?.toLowerCase() ?? 'medium') as Severity,
          message: `Poor Naming: ${issue.name}`,
          details: `Reason: ${issue.reason}`,
          recommendation: `Rename to: ${issue.improvement}`,
          ...(filePath === undefined ? {} : { filePath }),
          ...(line === undefined ? {} : { line }),
        };
      });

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

  private async collectCodeSample(context: AuditContext): Promise<{
    readonly codeSample: string;
    readonly fileCount: number;
    readonly files: ReadonlyArray<string>;
  }> {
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

    return { codeSample, fileCount: sortedFiles.length, files: sortedFiles };
  }
}
