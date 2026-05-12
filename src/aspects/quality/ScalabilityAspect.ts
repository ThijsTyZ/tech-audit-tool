import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

export class ScalabilityAspect implements AuditAspect {
  public readonly id = 'scalability' as AspectId;
  public readonly name = 'Scalability Analysis';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    let hasServer = false;
    let hasApiCalls = false;
    let hasAiCalls = false;

    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as Record<string, unknown>;
      const allDependencies = {
        ...(packageJson['dependencies'] as Record<string, string> | undefined),
        ...(packageJson['devDependencies'] as Record<string, string> | undefined),
      };

      hasServer =
        'express' in allDependencies ||
        'fastify' in allDependencies ||
        '@nestjs/core' in allDependencies ||
        'koa' in allDependencies;

      hasApiCalls =
        'axios' in allDependencies || 'node-fetch' in allDependencies || 'got' in allDependencies;

      hasAiCalls =
        '@anthropic-ai/sdk' in allDependencies ||
        'openai' in allDependencies ||
        '@google/generative-ai' in allDependencies;

      // Check for caching library
      if (hasServer || hasApiCalls) {
        const hasCaching =
          'redis' in allDependencies ||
          'ioredis' in allDependencies ||
          'node-cache' in allDependencies ||
          'lru-cache' in allDependencies ||
          'keyv' in allDependencies ||
          'cache-manager' in allDependencies;

        if (!hasCaching) {
          issues.push({
            severity: 'medium',
            message: 'No caching library detected for API-heavy application',
            recommendation:
              'Add a caching strategy (Redis, lru-cache, node-cache) to reduce repeated API calls and database queries.',
          });
          score -= 8;
        }
      }

      // Check for AI API calls without caching
      if (hasAiCalls) {
        const hasCaching =
          'redis' in allDependencies ||
          'ioredis' in allDependencies ||
          'lru-cache' in allDependencies ||
          'cache-manager' in allDependencies;

        if (!hasCaching) {
          issues.push({
            severity: 'medium',
            message: 'AI API calls detected without caching strategy',
            recommendation:
              'AI API calls are expensive. Add caching (Redis, lru-cache) to avoid repeated calls for identical inputs.',
          });
          score -= 5;
        }
      }

      // Check for background job processing
      if (hasServer) {
        const hasJobQueue =
          'bull' in allDependencies ||
          'bullmq' in allDependencies ||
          'agenda' in allDependencies ||
          'bee-queue' in allDependencies ||
          'pg-boss' in allDependencies;

        if (!hasJobQueue && hasAiCalls) {
          issues.push({
            severity: 'low',
            message: 'No background job queue for long-running tasks',
            recommendation:
              'Add a job queue (BullMQ, Agenda, pg-boss) for long-running tasks like AI processing, email sending, and report generation.',
          });
          score -= 3;
        }
      }
    } catch {
      // No package.json
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} scalability issue(s).`
          : 'No scalability issues detected.',
      details:
        'Checked for caching strategy, AI API call optimization, and background job processing.',
      issues,
    };
  }
}
