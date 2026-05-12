import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

interface PaidApi {
  readonly name: string;
  readonly packageName: string;
  readonly category: string;
}

const paidApis: ReadonlyArray<PaidApi> = [
  { name: 'Stripe', packageName: 'stripe', category: 'Payment' },
  { name: 'Twilio', packageName: 'twilio', category: 'Communication' },
  { name: 'SendGrid', packageName: '@sendgrid/mail', category: 'Email' },
  { name: 'OpenAI', packageName: 'openai', category: 'AI' },
  { name: 'Anthropic', packageName: '@anthropic-ai/sdk', category: 'AI' },
  { name: 'AWS SDK', packageName: '@aws-sdk/client-s3', category: 'Cloud' },
  { name: 'AWS SDK v2', packageName: 'aws-sdk', category: 'Cloud' },
  { name: 'Google Cloud', packageName: '@google-cloud/storage', category: 'Cloud' },
  { name: 'Azure', packageName: '@azure/storage-blob', category: 'Cloud' },
  { name: 'Mailgun', packageName: 'mailgun.js', category: 'Email' },
  { name: 'Postmark', packageName: 'postmark', category: 'Email' },
  { name: 'Algolia', packageName: 'algoliasearch', category: 'Search' },
  { name: 'Firebase', packageName: 'firebase', category: 'Cloud' },
  { name: 'Vercel AI', packageName: 'ai', category: 'AI' },
  { name: 'Replicate', packageName: 'replicate', category: 'AI' },
];

export class CostRiskAspect implements AuditAspect {
  public readonly id = 'cost-risk' as AspectId;
  public readonly name = 'Cost & Operational Risk';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as Record<string, unknown>;
      const allDependencies = {
        ...(packageJson['dependencies'] as Record<string, string> | undefined),
        ...(packageJson['devDependencies'] as Record<string, string> | undefined),
      };

      // Detect paid APIs
      const detectedPaidApis: Array<PaidApi> = [];
      for (const api of paidApis) {
        if (api.packageName in allDependencies) {
          detectedPaidApis.push(api);
        }
      }

      if (detectedPaidApis.length > 0) {
        const apiList = detectedPaidApis.map((api) => `${api.name} (${api.category})`).join(', ');
        issues.push({
          severity: 'info',
          message: `Paid API dependencies detected: ${apiList}`,
          recommendation:
            'Document expected costs and set up usage monitoring/alerts for paid APIs to prevent unexpected bills.',
        });

        // Check for AI APIs without caching
        const hasAiApis = detectedPaidApis.some((api) => api.category === 'AI');
        if (hasAiApis) {
          const hasCaching =
            'redis' in allDependencies ||
            'ioredis' in allDependencies ||
            'lru-cache' in allDependencies ||
            'node-cache' in allDependencies;

          if (!hasCaching) {
            issues.push({
              severity: 'medium',
              message: 'AI API usage detected without caching — potential cost risk',
              recommendation:
                'Add caching for AI API responses to reduce costs. Cache identical prompts/queries to avoid repeated API calls.',
            });
            score -= 8;
          }
        }
      }

      // Check for vendor lock-in (cloud SDKs without abstraction)
      const cloudSdks = detectedPaidApis.filter((api) => api.category === 'Cloud');
      if (cloudSdks.length >= 2) {
        issues.push({
          severity: 'low',
          message: `Multiple cloud vendor SDKs detected: ${cloudSdks.map((s) => s.name).join(', ')}`,
          recommendation:
            'Using multiple cloud SDKs increases complexity. Consider an abstraction layer if switching providers is anticipated.',
        });
        score -= 3;
      } else if (cloudSdks.length === 1) {
        issues.push({
          severity: 'info',
          message: `Single cloud vendor dependency: ${cloudSdks[0]?.name ?? 'unknown'}`,
          recommendation:
            'Consider abstracting cloud-specific APIs behind interfaces to reduce vendor lock-in.',
        });
      }

      // Check for missing usage limits
      const hasServer =
        'express' in allDependencies ||
        'fastify' in allDependencies ||
        '@nestjs/core' in allDependencies;

      if (hasServer && detectedPaidApis.length > 0) {
        const hasRateLimiting =
          'express-rate-limit' in allDependencies ||
          '@nestjs/throttler' in allDependencies ||
          'rate-limiter-flexible' in allDependencies;

        if (!hasRateLimiting) {
          issues.push({
            severity: 'medium',
            message: 'Server uses paid APIs but has no rate limiting',
            recommendation:
              'Add rate limiting to prevent abuse that could generate excessive API costs.',
          });
          score -= 5;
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
          ? `Found ${issues.length.toString()} cost/operational risk(s).`
          : 'No cost risks detected.',
      details:
        'Checked for paid API usage, caching for expensive calls, vendor lock-in, and usage limits.',
      issues,
    };
  }
}
