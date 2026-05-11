import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';

function checkFilePresence(files: ReadonlyArray<string>, patterns: ReadonlyArray<string>): boolean {
  const lowerFiles = files.map((file) => file.toLowerCase());
  return patterns.some((pattern) =>
    lowerFiles.some((file) => file.includes(pattern.toLowerCase())),
  );
}

export class InfrastructureAspect implements AuditAspect {
  public readonly id = 'infrastructure' as AspectId;
  public readonly name = 'Infrastructure & Deployment';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Check for Dockerfile
    const hasDockerfile = checkFilePresence(context.files, ['dockerfile', 'Dockerfile']);
    if (hasDockerfile) {
      // Check Dockerfile quality
      try {
        const dockerfilePath = context.files.find(
          (file) =>
            file.toLowerCase().endsWith('dockerfile') || file.toLowerCase().includes('dockerfile'),
        );
        if (dockerfilePath) {
          const content = await context.readFile(dockerfilePath);

          // Check for multi-stage builds
          const fromCount = (content.match(/^FROM\s/gm) || []).length;
          if (fromCount < 2) {
            issues.push({
              severity: 'low',
              message: 'Dockerfile without multi-stage build',
              filePath: dockerfilePath,
              recommendation:
                'Use multi-stage Docker builds to reduce final image size by separating build and runtime stages.',
            });
            score -= 3;
          }

          // Check for non-root user
          if (!/^USER\s/m.test(content)) {
            issues.push({
              severity: 'medium',
              message: 'Dockerfile runs as root user',
              filePath: dockerfilePath,
              recommendation:
                'Add a USER instruction to run the container as a non-root user for security.',
            });
            score -= 5;
          }
        }
      } catch {
        // Ignore read errors
      }
    }

    // Check for environment separation
    const hasEnvironmentExample = checkFilePresence(context.files, ['.env.example', '.env.sample']);
    if (!hasEnvironmentExample) {
      issues.push({
        severity: 'low',
        message: 'No .env.example file found',
        recommendation:
          'Create a .env.example file documenting all required environment variables with placeholder values.',
      });
      score -= 3;
    }

    // Check for health check endpoints
    let hasHealthCheck = false;
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as Record<string, unknown>;
      const allDependencies = {
        ...(packageJson['dependencies'] as Record<string, string> | undefined),
      };

      const hasServer =
        'express' in allDependencies ||
        'fastify' in allDependencies ||
        '@nestjs/core' in allDependencies ||
        'koa' in allDependencies;

      if (hasServer) {
        // Check source files for health endpoints (filtered to avoid scanning node_modules, etc.)
        const ig = await createGitignoreFilter(context);
        const sourceFiles = await filterSourceFiles(context, ig, ['.ts', '.js', '.mjs', '.cjs']);

        for (const file of sourceFiles) {
          try {
            const content = await context.readFile(file);
            if (/['"]\/health(?:z)?['"]/.test(content) || /['"]\/ready['"]/.test(content)) {
              hasHealthCheck = true;
              break;
            }
          } catch {
            // Ignore
          }
        }

        if (!hasHealthCheck) {
          issues.push({
            severity: 'medium',
            message: 'No health check endpoint detected',
            recommendation:
              'Add a /health or /healthz endpoint for container orchestration (Kubernetes) health checks.',
          });
          score -= 5;
        }

        // Check for monitoring integration
        const hasMonitoring =
          '@sentry/node' in allDependencies ||
          'dd-trace' in allDependencies ||
          'newrelic' in allDependencies ||
          '@opentelemetry/sdk-node' in allDependencies ||
          'prom-client' in allDependencies;

        if (!hasMonitoring) {
          issues.push({
            severity: 'low',
            message: 'No server monitoring library detected',
            recommendation:
              'Add monitoring (Sentry, DataDog, Prometheus) to track server health and performance in production.',
          });
          score -= 3;
        }
      }
    } catch {
      // No package.json
    }

    // Check for deployment documentation
    const hasDeploymentDocumentation = checkFilePresence(context.files, [
      'deployment.md',
      'deploy.md',
      'DEPLOYMENT.md',
    ]);
    if (!hasDeploymentDocumentation && hasDockerfile) {
      issues.push({
        severity: 'low',
        message: 'No deployment documentation found',
        recommendation:
          'Add DEPLOYMENT.md with deployment steps, environment requirements, and rollback procedures.',
      });
      score -= 2;
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} infrastructure issue(s).`
          : 'No infrastructure issues detected.',
      details:
        'Checked Dockerfile quality, environment separation, health checks, monitoring, and deployment documentation.',
      issues,
    };
  }
}
