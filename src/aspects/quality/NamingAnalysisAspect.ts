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
        cleanResponse = cleanResponse.replace(/^```json/, '').trimEnd();
        if (cleanResponse.endsWith('```')) {
          cleanResponse = cleanResponse.slice(0, -3).trimEnd();
        }
      } else if (cleanResponse.startsWith('```')) {
        cleanResponse = cleanResponse.replace(/^```/, '').trimEnd();
        if (cleanResponse.endsWith('```')) {
          cleanResponse = cleanResponse.slice(0, -3).trimEnd();
        }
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

      // Try to parse the JSON first
      let result: NamingAnalysisResult;
      try {
        result = JSON.parse(jsonString) as NamingAnalysisResult;
      } catch (parseError) {
        // Only attempt auto-repair if the error likely indicates truncated/incomplete JSON
        // Different JavaScript engines may produce different error messages, so we check
        // for specific truncation-related message patterns
        const errorMessage: string =
          parseError instanceof Error ? parseError.message : String(parseError);
        const indicatesTruncation: boolean =
          errorMessage.includes('Unexpected end of JSON input') ||
          errorMessage.includes('Unterminated string in JSON') ||
          errorMessage.includes('Expected property name or') ||
          errorMessage.includes("Expected ',' or") ||
          errorMessage.includes('Expected double-quoted property name');

        if (!indicatesTruncation) {
          // For other JSON errors, just fail with the original error
          console.error('Failed to parse JSON from AI:', jsonString.slice(0, 500));
          throw new Error(`Invalid JSON from AI: ${errorMessage}`);
        }

        // Auto-repair truncated JSON by using a stack-based state machine to track
        // the order of opening brackets/braces while ignoring those inside quoted strings.
        // This ensures closing characters are appended in the correct LIFO order.
        console.warn('Truncated JSON detected from AI, attempting auto-repair...');

        const openStructures: Array<'{' | '['> = [];
        let inString = false;
        let escaped = false;

        for (const char of jsonString) {
          if (escaped) {
            // After a backslash, we're in escape mode. We simply reset the flag and continue.
            // This handles all escape sequences including \uXXXX (Unicode) - the following
            // characters (whether 'n', 't', 'u', or hex digits) are processed as regular
            // characters and won't affect bracket/brace counting when inside strings.
            escaped = false;
            continue;
          }

          if (char === '\\') {
            escaped = true;
            continue;
          }

          if (char === '"') {
            inString = !inString;
            continue;
          }

          if (!inString) {
            switch (char) {
              case '{': {
                openStructures.push('{');
                break;
              }
              case '}': {
                if (openStructures.at(-1) === '{') {
                  openStructures.pop();
                }
                break;
              }
              case '[': {
                openStructures.push('[');
                break;
              }
              case ']': {
                if (openStructures.at(-1) === '[') {
                  openStructures.pop();
                }
                break;
              }
              default: {
                break;
              }
            }
          }
        }

        // Handle edge case: if JSON ends with a backslash (truncated escape sequence),
        // the 'escaped' flag will still be true, indicating incomplete/truncated JSON.
        // The repair logic below will handle this by detecting unclosed brackets/braces
        // and truncating at the last complete comma position.

        // Remove any trailing partial value (cut back to last complete property). Find the last comma
        // that's not inside a string, and truncate from there only if it's near the end of the JSON
        // (suggesting an incomplete trailing item).
        let lastCommaIndex = -1;
        let currentInString = false;
        let currentEscaped = false;

        // Iterate through each character to find the last comma outside of strings
        let currentIndex = 0;
        for (const char of jsonString) {
          if (currentEscaped) {
            // After a backslash, we're in escape mode. We simply reset the flag and continue.
            // This handles all escape sequences including \uXXXX (Unicode) - the following
            // characters (whether 'n', 't', 'u', or hex digits) are processed as regular
            // characters and won't affect comma counting when inside strings.
            currentEscaped = false;
            currentIndex += 1;
            continue;
          }

          if (char === '\\') {
            currentEscaped = true;
            currentIndex += 1;
            continue;
          }

          if (char === '"') {
            currentInString = !currentInString;
            currentIndex += 1;
            continue;
          }

          if (!currentInString && char === ',') {
            lastCommaIndex = currentIndex;
          }

          currentIndex += 1;
        }

        // Heuristic for detecting incomplete trailing items: if there's very little content after
        // the last comma, it's likely an incomplete property/value that should be truncated.
        // This threshold prevents truncating commas inside complete structures while catching
        // genuine truncations like: '{"x": 1}, {"y":' or '{"items": [{"name": "x",'
        const maxTrailingContentLength = 10;
        const remainingContent = jsonString.slice(lastCommaIndex + 1).trim();
        const shouldTruncateAtComma =
          lastCommaIndex > 0 &&
          openStructures.length > 0 &&
          remainingContent.length <= maxTrailingContentLength &&
          remainingContent.length > 0;

        if (shouldTruncateAtComma) {
          jsonString = jsonString.slice(0, lastCommaIndex);
        }

        // Append missing closing brackets and braces in LIFO order (reverse of how they were opened)
        for (let index = openStructures.length - 1; index >= 0; index--) {
          const openChar = openStructures[index];
          jsonString += openChar === '{' ? '}' : ']';
        }

        // Clean trailing commas again after repair
        jsonString = jsonString.replaceAll(/,(\s*[}\]])/g, '$1');

        // Try parsing again after repair
        try {
          result = JSON.parse(jsonString) as NamingAnalysisResult;
        } catch (retryError) {
          console.error('Failed to parse JSON even after repair:', jsonString.slice(0, 500));
          throw new Error(
            `Invalid JSON from AI even after repair: ${retryError instanceof Error ? retryError.message : String(retryError)}`,
          );
        }
      }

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
