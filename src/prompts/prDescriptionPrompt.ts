import { withUntrustedDataPolicy, wrapUntrustedData } from '../utils/promptContext';

/** System prompt of the pr-description aspect. */
export const prDescriptionSystemPrompt = withUntrustedDataPolicy(
  'You are a critical code reviewer. Output only valid JSON, no trailing commas. Keep explanations brief.',
);

/** Prompt judging the PR title and description against one chunk of the diff. */
export function buildPrDescriptionPrompt(
  title: string,
  description: string,
  changedFiles: ReadonlyArray<string>,
  diffChunk: string,
  chunkIndex: number,
  totalChunks: number,
): string {
  const fileList =
    changedFiles.length > 0 ? changedFiles.join('\n') : '(no changed files detected)';
  const chunkNote =
    totalChunks > 1
      ? `\nNote: this PR's diff is large and has been split into ${totalChunks.toString()} parts; you are reviewing part ${(chunkIndex + 1).toString()} of ${totalChunks.toString()}. Judge the title and description against the changes you can see here.\n`
      : '';

  return `You are a Super Senior Technical Director reviewing a pull request.
Evaluate ONLY the quality of the PR title and description below, judged against the actual code changes.

PR title:
${wrapUntrustedData('PR title', title.length > 0 ? title : '(empty)')}
PR description:
${wrapUntrustedData('PR description', description.length > 0 ? description : '(empty)')}
${chunkNote}
Changed files:
${wrapUntrustedData('changed files', fileList)}

Actual changes in this PR:
${wrapUntrustedData('pull request diff', diffChunk)}

Your criteria:
1. **Descriptiveness**: Is the title clear and specific? Is the description present and informative? Flag empty, too short, or generic titles/descriptions (e.g. "Update", "fix", "WIP", "changes").
2. **Accuracy**: Do the title and description match what the diff actually changes? Flag discrepancies (e.g. the title says "fix typo" but the diff adds a new feature, or the description omits significant changes).
3. **Completeness**: Does the description explain the intent and notable changes well enough for a reviewer?

Output a JSON object with this exact format:
{
  "score": <number 0-100, strict grading where 100 is an excellent, accurate, descriptive title and description>,
  "summary": "<brief summary of the PR title & description quality>",
  "issues": [
    {
      "severity": "critical|high|medium|low",
      "message": "<short description of the problem>",
      "details": "<why is it a problem? be specific>",
      "recommendation": "<how to improve the title or description>"
    }
  ]
}

Only report genuine problems. If the title and description are descriptive and consistent with the changes, return a high score and an empty issues array.
Keep explanations concise to avoid response truncation.`;
}
