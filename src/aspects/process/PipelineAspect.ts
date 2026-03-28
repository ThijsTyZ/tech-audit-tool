import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
} from '../../types';

interface PipelineCheckResult {
  readonly isFound: boolean;
  readonly hasPrCheck: boolean;
  readonly details: string;
}

async function checkGitHubActions(context: AuditContext): Promise<PipelineCheckResult> {
  const githubWorkflowsDirectory = '.github/workflows';
  if (!(await context.fileExists(githubWorkflowsDirectory))) {
    return { isFound: false, hasPrCheck: false, details: '' };
  }

  const workflowFiles = context.files.filter(
    (f) =>
      f.startsWith(`${githubWorkflowsDirectory}/`) && (f.endsWith('.yml') || f.endsWith('.yaml')),
  );

  if (workflowFiles.length === 0) {
    return { isFound: false, hasPrCheck: false, details: '' };
  }

  let details = `**GitHub Actions:**\n`;
  let hasPrCheck = false;

  for (const file of workflowFiles) {
    try {
      const content = await context.readFile(file);
      const isPrTrigger = content.includes('pull_request:') || content.includes('pull_request');
      details += `- \`${file}\`: ${isPrTrigger ? '✅ PR Trigger found' : '⚠️ No explicit PR trigger found'}\n`;
      if (isPrTrigger) hasPrCheck = true;
    } catch {
      details += `- \`${file}\`: _Could not read content_\n`;
    }
  }
  details += '\n';

  return { isFound: true, hasPrCheck, details };
}

async function checkBitbucketPipelines(context: AuditContext): Promise<PipelineCheckResult> {
  const bitbucketFile = 'bitbucket-pipelines.yml';
  if (!(await context.fileExists(bitbucketFile))) {
    return { isFound: false, hasPrCheck: false, details: '' };
  }

  let details = `**Bitbucket Pipelines:**\n`;
  let hasPrCheck = false;

  try {
    const content = await context.readFile(bitbucketFile);
    const hasPrDefinitions = content.includes('pull-requests:') || content.includes('branches:');
    details += `- \`${bitbucketFile}\`: ${hasPrDefinitions ? '✅ PR/Branch checks found' : '⚠️ No explicit PR/Branch checks found'}\n`;
    if (hasPrDefinitions) hasPrCheck = true;
  } catch {
    details += `- \`${bitbucketFile}\`: _Could not read content_\n`;
  }

  return { isFound: true, hasPrCheck, details };
}

function calculatePipelineScore(
  foundPipelines: ReadonlyArray<string>,
  hasPrCheck: boolean,
): {
  readonly score: number;
  readonly summary: string;
  readonly issues: ReadonlyArray<AuditIssue>;
} {
  if (foundPipelines.length === 0) {
    return {
      score: 0,
      summary: 'No CI/CD pipeline configuration found.',
      issues: [
        {
          severity: 'high',
          message: 'No CI/CD pipeline found',
          recommendation:
            'Set up a CI/CD pipeline (GitHub Actions or Bitbucket Pipelines) to run automated checks.',
        },
      ],
    };
  }

  if (hasPrCheck) {
    return {
      score: 100,
      summary: `CI/CD configured with ${foundPipelines.join(', ')}.`,
      issues: [],
    };
  }

  return {
    score: 50,
    summary: `CI/CD found (${foundPipelines.join(', ')}) but no explicit PR checks detected.`,
    issues: [
      {
        severity: 'medium',
        message: 'Pipeline found but PR checks might be missing',
        recommendation:
          'Ensure your pipeline runs on pull requests (e.g., `on: pull_request` for GitHub).',
      },
    ],
  };
}

export class PipelineAspect implements AuditAspect {
  public readonly id = 'pipeline' as AspectId;
  public readonly name = 'CI/CD Pipeline';

  public async run(context: AuditContext): Promise<AspectResult> {
    const foundPipelines: Array<string> = [];
    let hasPrCheck = false;
    let details = '';

    const github = await checkGitHubActions(context);
    if (github.isFound) {
      foundPipelines.push('GitHub Actions');
      hasPrCheck ||= github.hasPrCheck;
      details += github.details;
    }

    const bitbucket = await checkBitbucketPipelines(context);
    if (bitbucket.isFound) {
      foundPipelines.push('Bitbucket Pipelines');
      hasPrCheck ||= bitbucket.hasPrCheck;
      details += bitbucket.details;
    }

    const { score, summary, issues } = calculatePipelineScore(foundPipelines, hasPrCheck);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details,
      issues: [...issues],
    };
  }
}
