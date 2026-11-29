import { withUntrustedDataPolicy, wrapUntrustedData } from '../utils/promptContext';

/** System prompt of the onboarding-readiness aspect's AI setup judgement. */
export const onboardingReadinessSystemPrompt = withUntrustedDataPolicy(
  'You are an automated code analysis tool. Output only valid JSON. No markdown code blocks.',
);

/** Prompt judging whether a newcomer could set the project up from its documentation. */
export function buildOnboardingReadinessPrompt(
  readmeContent: string,
  contributingContent: string,
  scripts: ReadonlyArray<string>,
): string {
  return `You are evaluating whether a new developer, with no prior context, could successfully clone this repository and get it running using ONLY the documentation below.

README:
${wrapUntrustedData('README', readmeContent)}
${contributingContent ? `\nCONTRIBUTING guide:\n${wrapUntrustedData('CONTRIBUTING guide', contributingContent)}\n` : ''}
Available package.json scripts:
${wrapUntrustedData('package.json scripts', scripts.length > 0 ? scripts.join(', ') : 'none found')}

Judge strictly: are prerequisites, install steps, how to run the project, and how to run tests all clearly documented? Identify concrete, specific gaps (e.g. "no Node version specified", "no instructions for running tests", "required environment variables aren't documented").

Output a JSON object with this exact format:
{
  "score": <number 0-100, 100 = a newcomer could set up and run the project with zero friction>,
  "gaps": ["<specific gap 1>", "<specific gap 2>"]
}
Only list genuine, concrete gaps. If the docs are sufficient, return a high score and an empty gaps array.`;
}
