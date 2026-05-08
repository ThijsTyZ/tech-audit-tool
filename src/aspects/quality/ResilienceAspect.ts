import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';

export class ResilienceAspect implements AuditAspect {
  public readonly id = 'resilience' as AspectId;
  public readonly name = 'Resilience & Error Recovery';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Check dependencies for resilience patterns
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as Record<string, unknown>;
      const allDependencies = {
        ...(packageJson['dependencies'] as Record<string, string> | undefined),
        ...(packageJson['devDependencies'] as Record<string, string> | undefined),
      };

      const isReactApp = 'react' in allDependencies;

      // Check for error boundary (React)
      if (isReactApp) {
        const hasErrorBoundary = 'react-error-boundary' in allDependencies;
        if (!hasErrorBoundary) {
          // Check source files for manual error boundaries
          const ig = await createGitignoreFilter(context);
          const sourceFiles = await filterSourceFiles(context, ig, ['.tsx', '.jsx']);
          let hasManualBoundary = false;

          for (const file of sourceFiles) {
            try {
              const content = await context.readFile(file);
              if (/componentDidCatch|getDerivedStateFromError/.test(content)) {
                hasManualBoundary = true;
                break;
              }
            } catch {
              // Ignore
            }
          }

          if (!hasManualBoundary) {
            issues.push({
              severity: 'medium',
              message: 'No React Error Boundary detected',
              recommendation:
                'Add error boundaries (react-error-boundary or manual componentDidCatch) to prevent full-page crashes from component errors.',
            });
            score -= 8;
          }
        }
      }

      // Check for monitoring integration
      const hasMonitoring =
        '@sentry/react' in allDependencies ||
        '@sentry/node' in allDependencies ||
        '@sentry/nextjs' in allDependencies ||
        'sentry' in allDependencies ||
        'dd-trace' in allDependencies ||
        'newrelic' in allDependencies ||
        '@opentelemetry/sdk-node' in allDependencies ||
        'pino' in allDependencies ||
        'winston' in allDependencies;

      if (!hasMonitoring) {
        issues.push({
          severity: 'medium',
          message: 'No error monitoring or structured logging detected',
          recommendation:
            'Add error monitoring (Sentry, DataDog, New Relic) or structured logging (pino, winston) to detect and diagnose production issues.',
        });
        score -= 5;
      }
    } catch {
      // No package.json
    }

    // Check for loading/error states in API-calling components
    const ig = await createGitignoreFilter(context);
    const componentFiles = await filterSourceFiles(context, ig, ['.tsx', '.jsx']);

    let apiComponentsWithoutErrorState = 0;
    for (const file of componentFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);

        const hasApiCall = /(?:fetch\s*\(|axios\.|useQuery|useSWR|useMutation)/.test(content);
        if (hasApiCall) {
          const hasErrorHandling =
            /(?:isError|error\s*&&|error\s*\?|\.catch\s*\(|onError|isLoading|loading\s*&&|loading\s*\?)/.test(
              content,
            );
          if (!hasErrorHandling) {
            apiComponentsWithoutErrorState++;
          }
        }
      } catch {
        // Ignore
      }
    }

    if (apiComponentsWithoutErrorState > 0) {
      issues.push({
        severity: 'medium',
        message: `${apiComponentsWithoutErrorState.toString()} component(s) with API calls but no visible loading/error states`,
        recommendation:
          'Add loading and error state handling in components that make API calls to improve user experience during failures.',
      });
      score -= Math.min(apiComponentsWithoutErrorState * 3, 15);
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} resilience issue(s).`
          : 'No resilience issues detected.',
      details: `Checked for error boundaries, monitoring integration, and loading/error states in ${componentFiles.length.toString()} components.`,
      issues,
    };
  }
}
