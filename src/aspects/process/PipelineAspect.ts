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

async function checkGitlabCi(context: AuditContext): Promise<PipelineCheckResult> {
  const gitlabFile = '.gitlab-ci.yml';
  if (!(await context.fileExists(gitlabFile))) {
    return { isFound: false, hasPrCheck: false, details: '' };
  }

  let details = '**GitLab CI:**\n';
  let hasPrCheck = false;

  try {
    const content = await context.readFile(gitlabFile);
    const hasMergeRequest =
      content.includes('merge_requests') || content.includes('merge_request_event');
    details += `- \`${gitlabFile}\`: ${hasMergeRequest ? '✅ Merge request trigger found' : '⚠️ No explicit merge request trigger found'}\n`;
    if (hasMergeRequest) hasPrCheck = true;
  } catch {
    details += `- \`${gitlabFile}\`: _Could not read content_\n`;
  }

  return { isFound: true, hasPrCheck, details };
}

async function checkAzurePipelines(context: AuditContext): Promise<PipelineCheckResult> {
  const azureFile = 'azure-pipelines.yml';
  if (!(await context.fileExists(azureFile))) {
    return { isFound: false, hasPrCheck: false, details: '' };
  }

  let details = '**Azure DevOps Pipelines:**\n';
  let hasPrCheck = false;

  try {
    const content = await context.readFile(azureFile);
    const hasPrTrigger = content.includes('pr:') || content.includes('pullRequest');
    details += `- \`${azureFile}\`: ${hasPrTrigger ? '✅ PR trigger found' : '⚠️ No explicit PR trigger found'}\n`;
    if (hasPrTrigger) hasPrCheck = true;
  } catch {
    details += `- \`${azureFile}\`: _Could not read content_\n`;
  }

  return { isFound: true, hasPrCheck, details };
}

function checkPipelineQuality(content: string, issues: Array<AuditIssue>, filePath: string): void {
  // Check for build/test/lint steps. Word boundaries keep e.g. `runs-on: ubuntu-latest`
  // from passing as a test step.
  const hasLint = /\b(?:lint|eslint|prettier|stylelint|biome|oxlint)/i.test(content);
  const hasTest = /\b(?:tests?|jest|vitest|mocha|cypress|playwright|karma)\b/i.test(content);
  const hasBuild = /\b(?:build|compile|tsc)/i.test(content);

  if (!hasLint) {
    issues.push({
      severity: 'low',
      message: 'No linting step detected in CI pipeline',
      filePath,
      recommendation: 'Add a lint step to your CI pipeline to catch code quality issues early.',
    });
  }
  if (!hasTest) {
    issues.push({
      severity: 'medium',
      message: 'No test step detected in CI pipeline',
      filePath,
      recommendation: 'Add a test step to your CI pipeline to prevent regressions.',
    });
  }
  if (!hasBuild) {
    issues.push({
      severity: 'low',
      message: 'No build step detected in CI pipeline',
      filePath,
      recommendation: 'Add a build step to verify compilation succeeds in CI.',
    });
  }

  // Check for hardcoded secrets in CI config
  if (/(?:password|secret|api_key|apikey|token)\s*[:=]\s*['"][^'"]+['"]/i.test(content)) {
    issues.push({
      severity: 'critical',
      message: 'Possible hardcoded secret in CI configuration',
      filePath,
      recommendation:
        'Never hardcode secrets in CI config files. Use environment variables or secret managers.',
    });
  }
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

    const gitlab = await checkGitlabCi(context);
    if (gitlab.isFound) {
      foundPipelines.push('GitLab CI');
      hasPrCheck ||= gitlab.hasPrCheck;
      details += gitlab.details;
    }

    const azure = await checkAzurePipelines(context);
    if (azure.isFound) {
      foundPipelines.push('Azure DevOps');
      hasPrCheck ||= azure.hasPrCheck;
      details += azure.details;
    }

    const { score, summary, issues } = calculatePipelineScore(foundPipelines, hasPrCheck);

    // Check pipeline quality for detected pipelines
    const qualityIssues: Array<AuditIssue> = [];
    const pipelineFiles = context.files.filter(
      (file) =>
        file.includes('.github/workflows/') ||
        file.endsWith('bitbucket-pipelines.yml') ||
        file.endsWith('.gitlab-ci.yml') ||
        file.endsWith('azure-pipelines.yml'),
    );
    for (const file of pipelineFiles) {
      try {
        const content = await context.readFile(file);
        checkPipelineQuality(content, qualityIssues, file);
      } catch {
        // Ignore read errors
      }
    }

    // Adjust score based on quality issues
    let adjustedScore = score;
    for (const issue of qualityIssues) {
      if (issue.severity === 'critical') adjustedScore -= 15;
      else if (issue.severity === 'medium') adjustedScore -= 5;
      else adjustedScore -= 2;
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, adjustedScore),
      summary,
      details,
      issues: [...issues, ...qualityIssues],
    };
  }
}
