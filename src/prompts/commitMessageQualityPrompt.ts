import { withUntrustedDataPolicy, wrapUntrustedData } from '../utils/promptContext';

/** System prompt of the commit-message-quality aspect's AI judgement. */
export const commitMessageQualitySystemPrompt = withUntrustedDataPolicy(
  'You are an automated code analysis tool. Output only valid JSON. No markdown code blocks.',
);

/** Prompt judging whether the PR's commit messages describe its diff. */
export function buildCommitMessageQualityPrompt(
  commits: ReadonlyArray<string>,
  diffExcerpt: string,
): string {
  return `You are a meticulous code reviewer assessing whether commit messages meaningfully describe the code changes in a pull request.

Commit messages in this PR (newest first):
${wrapUntrustedData('commit messages', commits.map((commit) => `- ${commit}`).join('\n'))}

Actual changes in this PR (diff, possibly truncated):
${wrapUntrustedData('pull request diff', diffExcerpt)}

Judge whether the commit messages, taken together, meaningfully and accurately describe what changed in the diff. Flag messages that are generic, misleading, or omit significant changes (e.g. "fix stuff" for a PR that adds a new feature, or a message that claims one change while the diff shows something else). Do not penalize concise messages that are still accurate and specific.

Output a JSON object with this exact format:
{
  "score": <number 0-100, 100 = messages accurately and specifically describe the diff>,
  "issue": "<short description of the problem, or empty string if the messages are good>",
  "recommendation": "<how to improve the commit messages, or empty string if none needed>"
}
Only report a genuine mismatch between the messages and the diff. If the messages are accurate and reasonably descriptive, return a high score and empty issue/recommendation.`;
}
