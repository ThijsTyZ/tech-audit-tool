import { withUntrustedDataPolicy, wrapUntrustedData } from '../utils/promptContext';

/** System prompt of the documentation aspect's README review. */
export const documentationSystemPrompt = withUntrustedDataPolicy(
  'Output only valid JSON. No markdown code blocks.',
);

/** Prompt reviewing the README, with the PR's documentation changes in PR mode. */
export function buildDocumentationPrompt(
  truncatedContent: string,
  isTruncated: boolean,
  documentationDiffSection: string,
): string {
  return `You are an expert technical writer. Review the provided README for a frontend project.
Evaluate clarity, installation, usage, and completeness.
Keep your response CONCISE.
Do not flag optional AI/LLM integration as a critical documentation gap if API keys and environment variables are already documented.
${isTruncated ? 'Note: The README content below has been truncated for analysis. Do not report truncation as a finding.' : ''}
Return a STRICT JSON object (no markdown, no trailing commas):
{
  "score": number,
  "summary": "Short summary",
  "findings": ["Finding 1", "Finding 2"],
  "recommendations": [
     { "severity": "low"|"medium"|"high", "title": "Issue title", "description": "Fix instructions" }
  ]
}

README Content:
${wrapUntrustedData('README', truncatedContent)}
${documentationDiffSection}`;
}

/** The PR's documentation changes, appended to the README prompt in PR mode. */
export function buildDocumentationDiffSection(documentationDiff: string): string {
  return `\nDocumentation changes in this PR:\n${wrapUntrustedData('documentation diff', documentationDiff)}\n\nJudge whether these changes to the documentation are consistent, complete, and correctly reflect the rest of the project.`;
}
