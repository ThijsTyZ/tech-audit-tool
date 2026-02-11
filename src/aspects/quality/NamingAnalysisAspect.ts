import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type Severity,
  type AspectId,
} from '../../types';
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

export class NamingAnalysisAspect implements AuditAspect {
  public readonly id = 'naming-analysis' as AspectId;
  public readonly name = 'Naming Conventions (AI)';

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

    // 1. Gather Context (Sampling)
    // We want to send a representative sample of code to the AI.
    // We'll prioritize TypeScript/JavaScript files in src/
    const sourceFiles = context.files.filter(
      (f) =>
        (f.endsWith('.ts') || f.endsWith('.tsx') || f.endsWith('.js') || f.endsWith('.jsx')) &&
        fileFilters.isSourceFile(f),
    );

    // Take up to 10 files (reduced from 15 to prevent response truncation)
    // Prefer shorter paths (root/core files)
    const sortedFiles = sourceFiles
      .toSorted((a: string, b: string) => a.length - b.length)
      .slice(0, 10);

    let codeSample = '';
    for (const file of sortedFiles) {
      try {
        const content = await context.readFile(file);
        // Truncate per file to avoid huge payload (reduced from 2000 to 1500)
        const truncated = content.length > 1500 ? `${content.slice(0, 1500)}...` : content;
        codeSample += `\n--- File: ${file} ---\n${truncated}\n`;
      } catch {
        // ignore
      }
    }

    if (!codeSample) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No source code found to analyze.',
        details: 'Could not find any .ts/.js files to analyze.',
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
Focus on exported functions, classes, and major variables.
Keep explanations concise to avoid response truncation.
`;

    try {
      const response = await context.aiService.generate(
        prompt,
        'You are a critical code reviewer. Output only valid JSON, no trailing commas. Keep explanations brief.',
      );

      // Strip markdown code fences if present
      let cleanResponse = response.trim();
      if (cleanResponse.startsWith('```json')) {
        cleanResponse = cleanResponse.replace(/^```json/, '').replace(/```$/, '');
      } else if (cleanResponse.startsWith('```')) {
        cleanResponse = cleanResponse.replace(/^```/, '').replace(/```$/, '');
      }

      // Extract JSON using indexOf/lastIndexOf for correct nested object handling
      const jsonStart = cleanResponse.indexOf('{');
      const jsonEnd = cleanResponse.lastIndexOf('}');

      if (jsonStart === -1 || jsonEnd === -1 || jsonEnd <= jsonStart) {
        throw new Error('No JSON found in AI response');
      }

      let jsonString = cleanResponse.slice(jsonStart, jsonEnd + 1);

      // Clean up common JSON issues from AI responses
      // Remove trailing commas before closing brackets/braces
      jsonString = jsonString.replaceAll(/,(\s*[}\]])/g, '$1');

      // Auto-repair truncated JSON by appending missing closing brackets/braces
      const openBrackets = (jsonString.match(/\[/g) || []).length;
      const closeBrackets = (jsonString.match(/\]/g) || []).length;
      const openBraces = (jsonString.match(/\{/g) || []).length;
      const closeBraces = (jsonString.match(/\}/g) || []).length;

      // Auto-repair only when there are missing closing brackets/braces (not excess)
      if (openBrackets > closeBrackets || openBraces > closeBraces) {
        console.warn('Truncated JSON detected from AI, attempting auto-repair...');
        // Remove any trailing partial value (cut back to last complete property)
        jsonString = jsonString.replace(/,\s*"[^"]*"?\s*:?\s*"?[^"]*$/, '');
        // Append missing closing brackets and braces
        for (let index = 0; index < openBrackets - closeBrackets; index++) {
          jsonString += ']';
        }
        for (let index = 0; index < openBraces - closeBraces; index++) {
          jsonString += '}';
        }
        // Clean trailing commas again after repair
        jsonString = jsonString.replaceAll(/,(\s*[}\]])/g, '$1');
      } else if (openBrackets < closeBrackets || openBraces < closeBraces) {
        // More closing than opening brackets/braces - fail fast
        throw new Error(
          `Malformed JSON from AI: excess closing brackets/braces (open brackets: ${openBrackets}, close brackets: ${closeBrackets}, open braces: ${openBraces}, close braces: ${closeBraces})`,
        );
      }

      // Try to parse
      let result: NamingAnalysisResult;
      try {
        result = JSON.parse(jsonString) as NamingAnalysisResult;
      } catch (parseError) {
        // If parsing fails, log the problematic JSON for debugging
        console.error('Failed to parse JSON from AI:', jsonString.slice(0, 500));
        throw new Error(
          `Invalid JSON from AI: ${parseError instanceof Error ? parseError.message : String(parseError)}`,
        );
      }

      const issues: Array<AuditIssue> = (result.issues || []).map((issue) => ({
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
        details: `Analyzed ${sortedFiles.length} files for naming conventions.`,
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
}
