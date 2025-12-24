import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';

export class PipelineAspect implements AuditAspect {
  public readonly id = 'pipeline' as AspectId;
  public readonly name = 'CI/CD Pipeline';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 0;
    let summary = 'No CI/CD pipeline configuration found.';
    let details = '';

    const foundPipelines: Array<string> = [];
    let hasPrCheck = false;

    // 1. Check for GitHub Actions
    const githubWorkflowsDirectory = '.github/workflows';
    if (await context.fileExists(githubWorkflowsDirectory)) {
      // We need to list files in this directory.
      // Since context.files is a flat list of all files, we can filter it.
      const workflowFiles = context.files.filter(
        (f) =>
          f.startsWith(`${githubWorkflowsDirectory}/`) &&
          (f.endsWith('.yml') || f.endsWith('.yaml')),
      );

      if (workflowFiles.length > 0) {
        foundPipelines.push('GitHub Actions');
        details += `**GitHub Actions:**\n`;

        for (const file of workflowFiles) {
          try {
            const content = await context.readFile(file);
            const isPrTrigger =
              content.includes('pull_request:') || content.includes('pull_request');
            details += `- \`${file}\`: ${isPrTrigger ? '✅ PR Trigger found' : '⚠️ No explicit PR trigger found'}\n`;
            if (isPrTrigger) hasPrCheck = true;
          } catch (_error) {
            details += `- \`${file}\`: _Could not read content_\n`;
          }
        }
        details += '\n';
      }
    }

    // 2. Check for Bitbucket Pipelines
    const bitbucketFile = 'bitbucket-pipelines.yml';
    if (await context.fileExists(bitbucketFile)) {
      foundPipelines.push('Bitbucket Pipelines');
      details += `**Bitbucket Pipelines:**\n`;
      try {
        const content = await context.readFile(bitbucketFile);
        const hasPrDefinitions =
          content.includes('pull-requests:') || content.includes('branches:'); // branches often used for PR-like flows
        details += `- \`${bitbucketFile}\`: ${hasPrDefinitions ? '✅ PR/Branch checks found' : '⚠️ No explicit PR/Branch checks found'}\n`;
        if (hasPrDefinitions) hasPrCheck = true;
      } catch (_error) {
        details += `- \`${bitbucketFile}\`: _Could not read content_\n`;
      }
    }

    // Scoring
    if (foundPipelines.length > 0) {
      if (hasPrCheck) {
        score = 100;
        summary = `CI/CD configured with ${foundPipelines.join(', ')}.`;
      } else {
        score = 50;
        summary = `CI/CD found (${foundPipelines.join(', ')}) but no explicit PR checks detected.`;
        issues.push({
          severity: 'medium',
          message: 'Pipeline found but PR checks might be missing',
          recommendation:
            'Ensure your pipeline runs on pull requests (e.g., `on: pull_request` for GitHub).',
        });
      }
    } else {
      issues.push({
        severity: 'high',
        message: 'No CI/CD pipeline found',
        recommendation:
          'Set up a CI/CD pipeline (GitHub Actions or Bitbucket Pipelines) to run automated checks.',
      });
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues,
    };
  }
}
