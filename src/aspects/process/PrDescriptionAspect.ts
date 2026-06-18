import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type Severity,
  type AspectId,
} from '../../types';
import { parseAiResponse } from '../../utils/aiResponseParser';

interface PrDescriptionIssue {
  readonly severity?: string;
  readonly message?: string;
  readonly details?: string;
  readonly recommendation?: string;
}

interface PrDescriptionResult {
  readonly score?: number;
  readonly summary?: string;
  readonly issues?: ReadonlyArray<PrDescriptionIssue>;
}

const maxDiffLength = 8000;

export class PrDescriptionAspect implements AuditAspect {
  public readonly id = 'pr-description' as AspectId;
  public readonly name = 'PR Title & Description (AI)';
  public readonly aiMode = 'required' as const;

  public async run(context: AuditContext): Promise<AspectResult> {
    if (!context.aiService) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'AI Service not available.',
        details: 'Skipping PR title & description analysis because no AI service is configured.',
        issues: [],
      };
    }

    if (!context.isPullRequestMode) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'Not applicable outside pull request review mode.',
        details: 'This aspect only runs when reviewing a pull request.',
        issues: [],
      };
    }

    const title = context.pullRequestTitle ?? '';
    const description = context.pullRequestDescription ?? '';
    const diffSummary = await this.collectDiffSummary(context);

    const prompt = this.buildPrompt(title, description, diffSummary);

    try {
      const response = await context.aiService.generate(
        prompt,
        'You are a critical code reviewer. Output only valid JSON, no trailing commas. Keep explanations brief.',
      );

      const result: PrDescriptionResult = parseAiResponse<PrDescriptionResult>(response);

      const issues: Array<AuditIssue> = (result.issues ?? []).map((issue) => ({
        severity: (issue.severity?.toLowerCase() ?? 'medium') as Severity,
        message: issue.message ?? 'PR description issue',
        ...(issue.details === undefined ? {} : { details: issue.details }),
        recommendation:
          issue.recommendation ?? 'Improve the PR title and description to reflect the changes.',
      }));

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: result.score ?? 50,
        summary: result.summary ?? 'PR Title & Description Analysis Complete',
        details:
          'Evaluated whether the PR title and description are descriptive and consistent with the changes.',
        issues,
      };
    } catch (error) {
      console.error('PR Description Analysis failed', error);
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

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async collectDiffSummary(context: AuditContext): Promise<string> {
    let changedFiles: ReadonlyArray<string> = [];
    try {
      changedFiles = await context.getChangedFiles();
    } catch {
      // ignore — fall back to diff only
    }

    let diff = '';
    try {
      diff = await context.getDiff();
    } catch {
      // ignore — diff may be unavailable
    }

    const truncatedDiff = diff.length > maxDiffLength ? `${diff.slice(0, maxDiffLength)}...` : diff;

    const fileList =
      changedFiles.length > 0 ? changedFiles.join('\n') : '(no changed files detected)';

    return `Changed files:\n${fileList}\n\nDiff:\n${truncatedDiff}`;
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private buildPrompt(title: string, description: string, diffSummary: string): string {
    return `You are a Super Senior Technical Director reviewing a pull request.
Evaluate ONLY the quality of the PR title and description below, judged against the actual code changes.

PR title: ${title.length > 0 ? title : '(empty)'}
PR description: ${description.length > 0 ? description : '(empty)'}

Actual changes in this PR:
${diffSummary}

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
}
