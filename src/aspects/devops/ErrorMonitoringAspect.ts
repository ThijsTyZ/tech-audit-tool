import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';

interface MonitoringSdk {
  readonly name: string;
  readonly dependencyPrefixes: ReadonlyArray<string>;
  readonly importPattern: RegExp;
}

const monitoringSdks: ReadonlyArray<MonitoringSdk> = [
  {
    name: 'Sentry',
    dependencyPrefixes: ['@sentry/'],
    importPattern: /['"]@sentry\//,
  },
  {
    name: 'Datadog',
    dependencyPrefixes: ['@datadog/browser-', 'dd-trace'],
    importPattern: /['"](?:@datadog\/browser-|dd-trace)/,
  },
  {
    name: 'Bugsnag',
    dependencyPrefixes: ['@bugsnag/'],
    importPattern: /['"]@bugsnag\//,
  },
  {
    name: 'Rollbar',
    dependencyPrefixes: ['rollbar', '@rollbar/'],
    importPattern: /['"](?:rollbar|@rollbar\/)/,
  },
  {
    name: 'New Relic',
    dependencyPrefixes: ['newrelic', '@newrelic/'],
    importPattern: /['"](?:newrelic|@newrelic\/)/,
  },
  {
    name: 'Elastic APM',
    dependencyPrefixes: ['elastic-apm-node', '@elastic/apm-rum'],
    importPattern: /['"](?:elastic-apm-node|@elastic\/apm-rum)/,
  },
  {
    name: 'Honeybadger',
    dependencyPrefixes: ['@honeybadger-io/'],
    importPattern: /['"]@honeybadger-io\//,
  },
  {
    name: 'Azure Application Insights',
    dependencyPrefixes: ['@microsoft/applicationinsights-', 'applicationinsights'],
    importPattern: /['"](?:@microsoft\/applicationinsights-|applicationinsights)/,
  },
];

// Initialization calls used by the supported SDKs.
const initializationPattern =
  /\b(?:init|start|configure|createClient|loadAppInsights)\s*\(|new\s+(?:Rollbar|ApplicationInsights)\s*\(/;

// Explicit error-reporting calls across the supported SDKs.
const captureCallPattern =
  /\b(?:captureException|captureMessage|captureEvent|notify|recordError|noticeError|addError|trackException)\s*\(/;

// Signals that the project defines React error boundaries.
const errorBoundaryPattern = /componentDidCatch|react-error-boundary|<ErrorBoundary\b/;

// Actual usage of the auto-reporting ErrorBoundary shipped with the Sentry React SDK.
const sentryBoundaryUsagePattern = /Sentry\.ErrorBoundary|withErrorBoundary\s*\(/;
const sentryReactImportPattern = /from\s+['"]@sentry\/(?:react|nextjs)['"]/;
const jsxErrorBoundaryPattern = /<ErrorBoundary\b/;

interface PackageJson {
  readonly dependencies?: Record<string, string>;
  readonly devDependencies?: Record<string, string>;
  readonly peerDependencies?: Record<string, string>;
  readonly optionalDependencies?: Record<string, string>;
}

function allDependencyNames(packageJson: PackageJson): ReadonlyArray<string> {
  return [
    ...Object.keys(packageJson.dependencies ?? {}),
    ...Object.keys(packageJson.devDependencies ?? {}),
    ...Object.keys(packageJson.peerDependencies ?? {}),
    ...Object.keys(packageJson.optionalDependencies ?? {}),
  ];
}

interface SourceScanResult {
  readonly hasInitialization: boolean;
  readonly hasCaptureCall: boolean;
  readonly hasErrorBoundary: boolean;
  readonly hasReportingBoundary: boolean;
}

function detectSdks(packageJson: PackageJson): ReadonlyArray<MonitoringSdk> {
  const dependencyNames = allDependencyNames(packageJson);
  return monitoringSdks.filter((sdk) =>
    dependencyNames.some((dependencyName) =>
      sdk.dependencyPrefixes.some((prefix) => dependencyName.startsWith(prefix)),
    ),
  );
}

function isReactProject(packageJson: PackageJson): boolean {
  return allDependencyNames(packageJson).includes('react');
}

async function scanSourceFiles(
  context: AuditContext,
  detectedSdks: ReadonlyArray<MonitoringSdk>,
): Promise<SourceScanResult> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
  const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

  let hasInitialization = false;
  let hasCaptureCall = false;
  let hasErrorBoundary = false;
  let hasReportingBoundary = false;

  for (const file of sourceFiles) {
    let content: string;
    try {
      content = await context.readFile(file);
    } catch {
      continue;
    }

    const importsSdk = detectedSdks.some((sdk) => sdk.importPattern.test(content));
    if (importsSdk && initializationPattern.test(content)) {
      hasInitialization = true;
    }
    if (captureCallPattern.test(content)) {
      hasCaptureCall = true;
    }
    // A reporting boundary requires actual usage: Sentry.ErrorBoundary / withErrorBoundary,
    // or an <ErrorBoundary> element in a file that imports the Sentry React SDK. A bare
    // import of @sentry/react does not count.
    const usesSentryBoundary =
      sentryBoundaryUsagePattern.test(content) ||
      (sentryReactImportPattern.test(content) && jsxErrorBoundaryPattern.test(content));
    if (usesSentryBoundary) {
      hasErrorBoundary = true;
      hasReportingBoundary = true;
    } else if (errorBoundaryPattern.test(content)) {
      hasErrorBoundary = true;
      if (captureCallPattern.test(content)) {
        hasReportingBoundary = true;
      }
    }
  }

  return { hasInitialization, hasCaptureCall, hasErrorBoundary, hasReportingBoundary };
}

export class ErrorMonitoringAspect implements AuditAspect {
  public readonly id = 'error-monitoring' as AspectId;
  public readonly name = 'Error Monitoring Integration';

  public async run(context: AuditContext): Promise<AspectResult> {
    let packageJson: PackageJson;
    try {
      packageJson = JSON.parse(await context.readFile('package.json')) as PackageJson;
    } catch {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Could not read package.json.',
        details: 'A valid package.json is required to detect error monitoring SDKs.',
        issues: [
          {
            severity: 'critical',
            message: 'Missing or invalid package.json',
            recommendation: 'Ensure the project contains a valid package.json file.',
          },
        ],
      };
    }

    const detectedSdks = detectSdks(packageJson);

    if (detectedSdks.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 25,
        summary: 'No error monitoring SDK detected.',
        details:
          'None of the supported error monitoring SDKs (Sentry, Datadog, Bugsnag, Rollbar, New Relic, Elastic APM, Honeybadger, Azure Application Insights) were found in package.json.',
        issues: [
          {
            severity: 'high',
            message: 'No error monitoring configured',
            details:
              'Without an error monitoring service, production errors are invisible: they only surface through user reports.',
            recommendation:
              'Add an error monitoring SDK (e.g. @sentry/browser, @sentry/node, @datadog/browser-rum or @bugsnag/js) and initialize it at application startup.',
          },
        ],
      };
    }

    const sdkNames = detectedSdks.map((sdk) => sdk.name).join(', ');
    const scan = await scanSourceFiles(context, detectedSdks);
    const issues: Array<AuditIssue> = [];
    const detailLines: Array<string> = [`Detected SDK(s): ${sdkNames}.`];
    let score = 100;

    if (scan.hasInitialization) {
      detailLines.push('SDK initialization call found in the source code.');
    } else {
      score = 60;
      detailLines.push('No SDK initialization call found in the source code.');
      issues.push({
        severity: 'medium',
        message: `${sdkNames} is listed in package.json but no initialization was found`,
        details:
          'The SDK dependency is installed, but no init/start/configure call was detected in the source files, so errors are likely not being reported.',
        recommendation:
          'Initialize the SDK as early as possible in the application entry point (e.g. Sentry.init({...}) or Bugsnag.start({...})).',
      });
    }

    if (isReactProject(packageJson) && scan.hasInitialization) {
      if (scan.hasReportingBoundary) {
        detailLines.push('Error boundaries appear to report to the monitoring SDK.');
      } else if (scan.hasErrorBoundary) {
        score = Math.min(score, 85);
        detailLines.push('Error boundaries were found, but none appear to report caught errors.');
        issues.push({
          severity: 'low',
          message: 'Error boundaries do not appear to report to the monitoring SDK',
          details:
            'React error boundaries swallow render errors: unless componentDidCatch (or an onError handler) forwards them to the monitoring SDK, they never reach it.',
          recommendation:
            'Report caught errors from error boundaries (e.g. Sentry.captureException(error) in componentDidCatch), or use the ErrorBoundary shipped with @sentry/react.',
        });
      } else {
        score = Math.min(score, 90);
        detailLines.push('No React error boundary was found.');
        issues.push({
          severity: 'low',
          message: 'No React error boundary found',
          details:
            'Without an error boundary, render errors unmount the whole tree and are only visible through global handlers.',
          recommendation:
            'Add an error boundary that reports to the monitoring SDK, e.g. the ErrorBoundary from @sentry/react or react-error-boundary with an onError handler.',
        });
      }
    } else if (scan.hasCaptureCall) {
      detailLines.push('Explicit error capture calls found in the source code.');
    }

    const summary =
      issues.length === 0
        ? `Error monitoring is configured (${sdkNames}).`
        : `Error monitoring (${sdkNames}) is present but incompletely wired.`;

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details: detailLines.map((line) => `- ${line}`).join('\n'),
      issues,
    };
  }
}
