import { type AuditContext } from '../types';

const maxDescriptionLength = 1000;

/**
 * Builds a prompt preamble describing the pull request being reviewed,
 * so AI aspects can judge changes in light of the PR's stated intent.
 * Returns an empty string when no PR title is available.
 */
export function buildPullRequestPromptContext(context: AuditContext): string {
  if (!context.isPullRequestMode || context.pullRequestTitle === undefined) {
    return '';
  }

  const lines: Array<string> = [`PR title: ${context.pullRequestTitle}`];

  if (context.pullRequestDescription !== undefined && context.pullRequestDescription.length > 0) {
    const description =
      context.pullRequestDescription.length > maxDescriptionLength
        ? `${context.pullRequestDescription.slice(0, maxDescriptionLength)}… (truncated)`
        : context.pullRequestDescription;
    lines.push(`PR description: ${description}`);
  }

  lines.push("Judge the changes in light of the PR's stated intent.", '');
  return lines.join('\n');
}
