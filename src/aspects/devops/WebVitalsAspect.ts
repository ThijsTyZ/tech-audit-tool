import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';
import {
  getAllDependencyNames,
  type PackageJsonWithDependencies,
} from '../../utils/packageDependencies';

interface RumSdk {
  readonly name: string;
  readonly dependencyPrefixes: ReadonlyArray<string>;
  readonly importPattern: RegExp;
}

// RUM SDKs that collect Web Vitals automatically once initialized.
const rumSdks: ReadonlyArray<RumSdk> = [
  {
    name: 'Datadog RUM',
    dependencyPrefixes: ['@datadog/browser-rum'],
    importPattern: /['"]@datadog\/browser-rum/,
  },
  {
    name: 'New Relic Browser',
    dependencyPrefixes: ['@newrelic/browser-agent'],
    importPattern: /['"]@newrelic\/browser-agent/,
  },
  {
    name: 'Elastic APM RUM',
    dependencyPrefixes: ['@elastic/apm-rum'],
    importPattern: /['"]@elastic\/apm-rum/,
  },
  {
    name: 'Grafana Faro',
    dependencyPrefixes: ['@grafana/faro-'],
    importPattern: /['"]@grafana\/faro-/,
  },
  {
    name: 'Vercel Speed Insights',
    dependencyPrefixes: ['@vercel/speed-insights'],
    importPattern: /['"]@vercel\/speed-insights/,
  },
  {
    name: 'Azure Application Insights',
    dependencyPrefixes: ['@microsoft/applicationinsights-web'],
    importPattern: /['"]@microsoft\/applicationinsights-web/,
  },
];

// Initialization calls (or mounting components) used by the supported RUM SDKs.
const rumInitializationPattern =
  /\b(?:init|initializeFaro|injectSpeedInsights|loadAppInsights)\s*\(|new\s+(?:BrowserAgent|ApplicationInsights)\s*\(|<SpeedInsights\b/;

// The web-vitals library: metric handlers of v3+ (onCLS) and legacy versions (getCLS).
const webVitalsImportPattern = /['"](?:web-vitals|next\/web-vitals)/;
const webVitalsHandlerPattern = /\b(?:on|get)(?:CLS|FID|INP|LCP|FCP|TTFB)\s*\(/;

// Next.js built-in Web Vitals reporting: the pages-router reportWebVitals export or
// the app-router useReportWebVitals hook.
const nextReportWebVitalsPattern = /\buseReportWebVitals\s*\(|\breportWebVitals\b/;

// Signals that measured metrics are forwarded to an endpoint or analytics.
const reportingSignalPattern =
  /navigator\.sendBeacon|\bfetch\s*\(|\baxios\b|\bgtag\s*\(|\bdataLayer\b|\banalytics\b|\btrack(?:Event|Metric)?\s*\(|\blogEvent\b/i;

interface SourceScanResult {
  readonly initializedRumSdkNames: ReadonlyArray<string>;
  readonly hasWebVitalsUsage: boolean;
  readonly hasReportingSignal: boolean;
}

function detectRumSdks(packageJson: PackageJsonWithDependencies): ReadonlyArray<RumSdk> {
  const dependencyNames = getAllDependencyNames(packageJson);
  return rumSdks.filter((sdk) =>
    dependencyNames.some((dependencyName) =>
      sdk.dependencyPrefixes.some((prefix) => dependencyName.startsWith(prefix)),
    ),
  );
}

async function scanSourceFiles(
  context: AuditContext,
  detectedRumSdks: ReadonlyArray<RumSdk>,
  isNextProject: boolean,
): Promise<SourceScanResult> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte'];
  const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

  const initializedRumSdkNames = new Set<string>();
  let hasWebVitalsUsage = false;
  let hasReportingSignal = false;

  for (const file of sourceFiles) {
    let content: string;
    try {
      content = await context.readFile(file);
    } catch {
      continue;
    }

    for (const sdk of detectedRumSdks) {
      if (sdk.importPattern.test(content) && rumInitializationPattern.test(content)) {
        initializedRumSdkNames.add(sdk.name);
      }
    }

    const usesWebVitalsLibrary =
      webVitalsImportPattern.test(content) && webVitalsHandlerPattern.test(content);
    const usesNextReporting = isNextProject && nextReportWebVitalsPattern.test(content);
    if (usesWebVitalsLibrary || usesNextReporting) {
      hasWebVitalsUsage = true;
      if (reportingSignalPattern.test(content)) {
        hasReportingSignal = true;
      }
    }
  }

  return {
    initializedRumSdkNames: [...initializedRumSdkNames],
    hasWebVitalsUsage,
    hasReportingSignal,
  };
}

function missingInstrumentationResult(aspectId: AspectId, aspectName: string): AspectResult {
  return {
    aspectId,
    aspectName,
    score: 25,
    summary: 'No Web Vitals or RUM instrumentation detected.',
    details:
      'Neither the web-vitals library nor a supported RUM SDK (Datadog RUM, New Relic Browser, Elastic APM RUM, Grafana Faro, Vercel Speed Insights, Azure Application Insights) was found.',
    issues: [
      {
        severity: 'high',
        message: 'No Web Vitals / RUM instrumentation configured',
        details:
          'Without real-user monitoring there is no visibility into the performance users actually experience: lab tools like Lighthouse only cover synthetic conditions.',
        recommendation:
          'Add the web-vitals library and report its metrics to an endpoint or analytics, or use a RUM SDK such as @datadog/browser-rum or @vercel/speed-insights.',
      },
    ],
  };
}

export class WebVitalsAspect implements AuditAspect {
  public readonly id = 'web-vitals' as AspectId;
  public readonly name = 'Web Vitals / RUM Instrumentation';

  public async run(context: AuditContext): Promise<AspectResult> {
    let packageJson: PackageJsonWithDependencies;
    try {
      packageJson = JSON.parse(
        await context.readFile('package.json'),
      ) as PackageJsonWithDependencies;
    } catch {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Could not read package.json.',
        details: 'A valid package.json is required to detect Web Vitals / RUM instrumentation.',
        issues: [
          {
            severity: 'critical',
            message: 'Missing or invalid package.json',
            recommendation: 'Ensure the project contains a valid package.json file.',
          },
        ],
      };
    }

    const dependencyNames = getAllDependencyNames(packageJson);
    const detectedRumSdks = detectRumSdks(packageJson);
    const hasWebVitalsDependency = dependencyNames.includes('web-vitals');
    const isNextProject = dependencyNames.includes('next');

    if (detectedRumSdks.length === 0 && !hasWebVitalsDependency && !isNextProject) {
      return missingInstrumentationResult(this.id, this.name);
    }

    const scan = await scanSourceFiles(context, detectedRumSdks, isNextProject);

    // A Next.js project only reports vitals when reportWebVitals/useReportWebVitals is
    // actually used, so without any dependency or usage it is still uninstrumented.
    if (detectedRumSdks.length === 0 && !hasWebVitalsDependency && !scan.hasWebVitalsUsage) {
      return missingInstrumentationResult(this.id, this.name);
    }

    const webVitalsRouteName = hasWebVitalsDependency ? 'web-vitals' : 'Next.js reportWebVitals';
    const wiredNames: Array<string> = [...scan.initializedRumSdkNames];
    if (scan.hasWebVitalsUsage && scan.hasReportingSignal) {
      wiredNames.push(webVitalsRouteName);
    }

    if (wiredNames.length > 0) {
      const names = wiredNames.join(', ');
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: `Web Vitals/RUM instrumentation is configured (${names}).`,
        details: `- ${names} collects real-user performance metrics and reports them.`,
        issues: [],
      };
    }

    const issues: Array<AuditIssue> = [];
    const detailLines: Array<string> = [];
    let score = 25;

    if (detectedRumSdks.length > 0) {
      const sdkNames = detectedRumSdks.map((sdk) => sdk.name).join(', ');
      score = Math.max(score, 60);
      detailLines.push(`${sdkNames} found in package.json, but no initialization call.`);
      issues.push({
        severity: 'medium',
        message: `${sdkNames} is listed in package.json but no initialization was found`,
        details:
          'The RUM SDK dependency is installed, but no init/start call was detected in the source files, so no real-user metrics are being collected.',
        recommendation:
          'Initialize the SDK at application startup (e.g. datadogRum.init({...}) or injectSpeedInsights()).',
      });
    }

    if (hasWebVitalsDependency && !scan.hasWebVitalsUsage) {
      score = Math.max(score, 60);
      detailLines.push('web-vitals found in package.json, but no metric handlers are registered.');
      issues.push({
        severity: 'medium',
        message: 'web-vitals is listed in package.json but no metric handlers were found',
        details:
          'The web-vitals library is installed, but no onCLS/onINP/onLCP (or legacy getCLS/getFID) handler call was detected, so no metrics are being measured.',
        recommendation:
          'Register the metric handlers at application startup, e.g. onCLS(sendToAnalytics); onINP(sendToAnalytics); onLCP(sendToAnalytics).',
      });
    }

    if (scan.hasWebVitalsUsage) {
      score = Math.max(score, 75);
      detailLines.push(
        `${webVitalsRouteName} measures metrics, but no reporting to an endpoint or analytics was found.`,
      );
      issues.push({
        severity: 'medium',
        message: 'Web Vitals are measured but do not appear to be reported anywhere',
        details:
          'Metric handlers are registered, but no reporting signal (sendBeacon, fetch, analytics call) was found in the files that use them, so the measurements never leave the browser.',
        recommendation:
          "Forward the collected metrics to an endpoint or analytics, e.g. navigator.sendBeacon('/vitals', JSON.stringify(metric)) inside the handler callback.",
      });
    }

    const detectedNames = [
      ...detectedRumSdks.map((sdk) => sdk.name),
      ...(hasWebVitalsDependency || scan.hasWebVitalsUsage ? [webVitalsRouteName] : []),
    ].join(', ');

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary: `Web Vitals/RUM instrumentation (${detectedNames}) is present but incompletely wired.`,
      details: detailLines.map((line) => `- ${line}`).join('\n'),
      issues,
    };
  }
}
