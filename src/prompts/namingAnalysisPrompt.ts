import { withUntrustedDataPolicy, wrapUntrustedData } from '../utils/promptContext';

/** System prompt of the naming-analysis aspect. */
export const namingAnalysisSystemPrompt = withUntrustedDataPolicy(
  'You are a critical code reviewer. Output only valid JSON, no trailing commas. Keep explanations brief.',
);

/** Prompt for one chunk of code samples (or of a PR diff) to review for naming. */
export function buildNamingAnalysisPrompt(
  prPromptContext: string,
  codeChunk: string,
  chunkIndex: number,
  totalChunks: number,
): string {
  const chunkNote =
    totalChunks > 1
      ? `Note: this PR's changes are large and have been split into ${totalChunks.toString()} parts; you are reviewing part ${(chunkIndex + 1).toString()} of ${totalChunks.toString()}.\n`
      : '';

  return `
${prPromptContext}${chunkNote}You are a Super Senior Technical Director and Code Reviewer known for being extremely strict about naming conventions.
Review the following code samples and critique the naming of variables, functions, classes, interfaces, and components.

Code Samples:
${wrapUntrustedData('code samples', codeChunk)}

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
      "filePath": "<the exact path from the '--- File: ... ---' header, or from the diff's file header, the name appears in>",
      "line": <1-based line number where the name is declared, omit if not certain>
    }
  ]
}

Only report names that are genuinely improvable.
Do not flag interface or type names that accurately describe their domain concept, even if the name seems unusual.
Focus on exported functions, classes, and major variables.
Keep explanations concise to avoid response truncation.
`;
}
