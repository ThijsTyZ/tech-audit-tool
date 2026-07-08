import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { createGitignoreFilter, filterSourceFiles } from '../../utils/fileFilters';
import {
  createMissingPackageJsonResult,
  filterByDependencyPrefixes,
  getAllDependencyNames,
  readPackageJson,
} from '../../utils/packageDependencies';

interface RumSdk {
  readonly name: string;
  readonly dependencyPrefixes: ReadonlyArray<string>;
  readonly importPattern: RegExp;
  // Tied to the SDK's own identifiers, so an unrelated `.init()` call (i18next,
  // firebase) in a file that merely mentions the package cannot count as
  // initialization.
  readonly initializationPattern: RegExp;
  // Dedicated RUM SDKs imply intent: installed-but-uninitialized is reported as an
  // issue. Non-dedicated SDKs (Sentry is primarily error monitoring) only count
  // when their RUM/tracing feature is actually wired.
  readonly isDedicatedRumSdk: boolean;
}

// SDKs and modules that collect Web Vitals automatically once initialized.
const rumSdks: ReadonlyArray<RumSdk> = [
  {
    name: 'Datadog RUM',
    dependencyPrefixes: ['@datadog/browser-rum'],
    importPattern: /['"]@datadog\/browser-rum/,
    initializationPattern: /\b(?:datadogRum|DD_RUM)\s*\.\s*init\s*\(/,
    isDedicatedRumSdk: true,
  },
  {
    name: 'New Relic Browser',
    dependencyPrefixes: ['@newrelic/browser-agent'],
    importPattern: /['"]@newrelic\/browser-agent/,
    initializationPattern: /new\s+(?:BrowserAgent|MicroAgent)\s*\(/,
    isDedicatedRumSdk: true,
  },
  {
    name: 'Elastic APM RUM',
    dependencyPrefixes: ['@elastic/apm-rum'],
    importPattern: /['"]@elastic\/apm-rum/,
    // Covers `init({...})` (directly imported), the documented `init as initApm`
    // alias, and `apm.init({...})`; the lookbehind keeps `i18next.init(` out.
    initializationPattern: /\binitApm\s*\(|\bapm\s*\.\s*init\s*\(|(?<![.\w])init\s*\(/,
    isDedicatedRumSdk: true,
  },
  {
    name: 'Grafana Faro',
    dependencyPrefixes: ['@grafana/faro-'],
    importPattern: /['"]@grafana\/faro-/,
    initializationPattern: /\binitializeFaro\s*\(/,
    isDedicatedRumSdk: true,
  },
  {
    name: 'Vercel Speed Insights',
    dependencyPrefixes: ['@vercel/speed-insights'],
    importPattern: /['"]@vercel\/speed-insights/,
    // The component can be mounted as <SpeedInsights /> (JSX) or the kebab-case
    // <speed-insights /> in Vue templates.
    initializationPattern: /\binjectSpeedInsights\s*\(|<SpeedInsights\b|<speed-insights\b/,
    isDedicatedRumSdk: true,
  },
  {
    name: 'Azure Application Insights',
    dependencyPrefixes: ['@microsoft/applicationinsights-web'],
    importPattern: /['"]@microsoft\/applicationinsights-web/,
    initializationPattern: /\bloadAppInsights\s*\(|new\s+ApplicationInsights\s*\(/,
    isDedicatedRumSdk: true,
  },
  {
    name: 'Nuxt Web Vitals module',
    dependencyPrefixes: ['@nuxtjs/web-vitals'],
    importPattern: /['"]@nuxtjs\/web-vitals['"]/,
    // The module reports automatically once registered in nuxt.config; the
    // registration string itself is the initialization.
    initializationPattern: /['"]@nuxtjs\/web-vitals['"]/,
    isDedicatedRumSdk: true,
  },
  {
    name: 'Sentry Browser Tracing',
    dependencyPrefixes: ['@sentry/'],
    importPattern: /['"]@sentry\//,
    initializationPattern: /\bbrowserTracingIntegration\s*\(|new\s+BrowserTracing\s*\(/,
    isDedicatedRumSdk: false,
  },
];

// The web-vitals library: metric handlers of v3+ (onCLS) and legacy versions (getCLS).
const webVitalsImportPattern = /['"](?:web-vitals|next\/web-vitals)/;
const webVitalsHandlerPattern = /\b(?:on|get)(?:CLS|FID|INP|LCP|FCP|TTFB)\s*\(/;

// Next.js built-in Web Vitals reporting. Requires the actual API surface (the
// useReportWebVitals hook call or the pages-router reportWebVitals export), so a
// comment or leftover import mentioning the word does not count.
const useReportWebVitalsPattern = /\buseReportWebVitals\s*\(/;
// Next.js only picks up a *named* reportWebVitals export from pages/_app; a
// default export would not be called, so it deliberately does not match.
const reportWebVitalsFunctionExportPattern =
  /export\s+(?:async\s+)?function\s+reportWebVitals\s*\(/;
const reportWebVitalsConstExportPattern = /export\s+const\s+reportWebVitals\s*=/;

function hasNextReportingApi(content: string): boolean {
  return (
    useReportWebVitalsPattern.test(content) ||
    reportWebVitalsFunctionExportPattern.test(content) ||
    reportWebVitalsConstExportPattern.test(content)
  );
}

// Signals that measured metrics are forwarded somewhere. Deliberately excludes bare
// fetch()/axios (too common in unrelated data code); a fetch only counts when its
// URL looks like a metrics/analytics endpoint. The analytics term requires a call
// or member access so an import path alone does not match.
const beaconSignalPattern = /\bsendBeacon\s*\(|\bgtag\s*\(|\bdataLayer\b|analytics\w*\s*[.(]/i;
const trackingCallSignalPattern = /\blogEvent\s*\(|\btrack(?:Event|Metric)?\s*\(/i;
const metricsEndpointFetchPattern =
  /\b(?:fetch|axios(?:\.\w+)?)\s*\(\s*[^)'"]{0,40}['"][^'"]{0,120}(?:vitals|metric|analytics|collect|beacon|telemetry|rum)/i;
// A handler passed a named callback reports through a function defined or imported
// elsewhere (possibly another file); console.* callbacks do not count.
const namedCallbackPattern =
  /\b(?:(?:on|get)(?:CLS|FID|INP|LCP|FCP|TTFB)|useReportWebVitals)\s*\(\s*(?!console\b)[A-Za-z_$][\w$]*\s*[,)]/;

// Frameworks (and the html entry point) that signal a browser UI; used to skip the
// aspect neutrally on server-only projects instead of penalizing them.
const uiFrameworkDependencies: ReadonlyArray<string> = [
  'react',
  'preact',
  'vue',
  'nuxt',
  'next',
  'svelte',
  '@angular/core',
  'solid-js',
  'lit',
  'astro',
  'jquery',
];

// Directories whose index.html is generated output (coverage reports, built
// docs) rather than a hand-written browser entry point.
const generatedHtmlDirectories: ReadonlySet<string> = new Set([
  'node_modules',
  'coverage',
  'dist',
  'build',
  'out',
  'docs',
  'reports',
  '.next',
]);

function isUiEntryPointHtml(file: string): boolean {
  const segments = file.split(/[/\\]/);
  return (
    segments.at(-1) === 'index.html' &&
    !segments.some((segment) => generatedHtmlDirectories.has(segment.toLowerCase()))
  );
}

function isBrowserUiProject(
  dependencyNames: ReadonlyArray<string>,
  files: ReadonlyArray<string>,
): boolean {
  return (
    uiFrameworkDependencies.some((dependency) => dependencyNames.includes(dependency)) ||
    files.some((file) => isUiEntryPointHtml(file))
  );
}

interface SourceScanResult {
  readonly initializedRumSdkNames: ReadonlyArray<string>;
  readonly hasWebVitalsLibraryUsage: boolean;
  readonly hasNextReportingUsage: boolean;
  readonly hasReportingSignal: boolean;
}

const emptyScanResult: SourceScanResult = {
  initializedRumSdkNames: [],
  hasWebVitalsLibraryUsage: false,
  hasNextReportingUsage: false,
  hasReportingSignal: false,
};

function hasReportingSignalInUsageFile(content: string): boolean {
  return (
    beaconSignalPattern.test(content) ||
    trackingCallSignalPattern.test(content) ||
    metricsEndpointFetchPattern.test(content) ||
    namedCallbackPattern.test(content)
  );
}

async function scanSourceFiles(
  context: AuditContext,
  detectedRumSdks: ReadonlyArray<RumSdk>,
  hasWebVitalsDependency: boolean,
  isNextProject: boolean,
): Promise<SourceScanResult> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte'];
  // SDK initialization commonly lives in src/config/, which the default source
  // filter excludes.
  const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions, [
    'config',
    'configs',
  ]);

  const initializedRumSdkNames: Array<string> = [];
  const pendingSdks = new Set(detectedRumSdks);
  let hasWebVitalsLibraryUsage = false;
  let hasNextReportingUsage = false;
  let hasReportingSignal = false;

  for (const file of sourceFiles) {
    // All flags are monotonic, so once every positive signal is found nothing can
    // change and the remaining files need not be read.
    const isUsageSettled =
      hasWebVitalsLibraryUsage && hasReportingSignal && (hasNextReportingUsage || !isNextProject);
    if (pendingSdks.size === 0 && isUsageSettled) {
      break;
    }

    let content: string;
    try {
      content = await context.readFile(file);
    } catch {
      continue;
    }

    for (const sdk of pendingSdks) {
      if (sdk.importPattern.test(content) && sdk.initializationPattern.test(content)) {
        initializedRumSdkNames.push(sdk.name);
        pendingSdks.delete(sdk);
      }
    }

    // With the dependency declared, handler calls are web-vitals even when the
    // import lives in another file (re-export barrels, wrapper modules).
    if (
      webVitalsHandlerPattern.test(content) &&
      (hasWebVitalsDependency || webVitalsImportPattern.test(content))
    ) {
      hasWebVitalsLibraryUsage = true;
      hasReportingSignal ||= hasReportingSignalInUsageFile(content);
    }
    if (isNextProject && hasNextReportingApi(content)) {
      hasNextReportingUsage = true;
      hasReportingSignal ||= hasReportingSignalInUsageFile(content);
    }
  }

  return {
    initializedRumSdkNames,
    hasWebVitalsLibraryUsage,
    hasNextReportingUsage,
    hasReportingSignal,
  };
}

const supportedInstrumentationNames = [
  'the web-vitals library',
  'Next.js reportWebVitals',
  ...rumSdks.map((sdk) => sdk.name),
].join(', ');

function missingInstrumentationResult(aspectId: AspectId, aspectName: string): AspectResult {
  return {
    aspectId,
    aspectName,
    score: 25,
    summary: 'No Web Vitals or RUM instrumentation detected.',
    details: `No Web Vitals reporting or RUM SDK initialization was found (supported: ${supportedInstrumentationNames}).`,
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
    const packageJson = await readPackageJson(context);
    if (packageJson === undefined) {
      return createMissingPackageJsonResult(
        this.id,
        this.name,
        'A valid package.json is required to detect Web Vitals / RUM instrumentation.',
      );
    }

    const dependencyNames = getAllDependencyNames(packageJson);
    const detectedRumSdks = filterByDependencyPrefixes(rumSdks, dependencyNames);
    const dedicatedRumSdks = detectedRumSdks.filter((sdk) => sdk.isDedicatedRumSdk);
    const hasWebVitalsDependency = dependencyNames.includes('web-vitals');
    const isNextProject = dependencyNames.includes('next');

    // Server-only projects have no real-user browser metrics to collect; skip
    // neutrally instead of penalizing them (the registry relevance flag only
    // affects the interactive default, not CI runs).
    const isApplicable =
      isBrowserUiProject(dependencyNames, context.files) ||
      dedicatedRumSdks.length > 0 ||
      hasWebVitalsDependency;
    if (!isApplicable) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'Not a browser UI project; Web Vitals / RUM instrumentation is not applicable.',
        details:
          'No UI framework, index.html, web-vitals dependency, or RUM SDK was found, so there are no real-user browser metrics to instrument. Skipping analysis.',
        issues: [],
      };
    }

    const isWorthScanning = detectedRumSdks.length > 0 || hasWebVitalsDependency || isNextProject;
    const scan = isWorthScanning
      ? await scanSourceFiles(context, detectedRumSdks, hasWebVitalsDependency, isNextProject)
      : emptyScanResult;

    const hasAnyInstrumentation =
      dedicatedRumSdks.length > 0 ||
      hasWebVitalsDependency ||
      scan.initializedRumSdkNames.length > 0 ||
      scan.hasWebVitalsLibraryUsage ||
      scan.hasNextReportingUsage;
    if (!hasAnyInstrumentation) {
      return missingInstrumentationResult(this.id, this.name);
    }

    const wiredRouteNames: Array<string> = [...scan.initializedRumSdkNames];
    if (scan.hasWebVitalsLibraryUsage && scan.hasReportingSignal) {
      wiredRouteNames.push('web-vitals');
    }
    if (scan.hasNextReportingUsage && scan.hasReportingSignal) {
      wiredRouteNames.push('Next.js reportWebVitals');
    }
    const isFullyWired = wiredRouteNames.length > 0;

    const issues: Array<AuditIssue> = [];

    const uninitializedDedicatedSdks = dedicatedRumSdks.filter(
      (sdk) => !scan.initializedRumSdkNames.includes(sdk.name),
    );
    if (uninitializedDedicatedSdks.length > 0) {
      const sdkNames = uninitializedDedicatedSdks.map((sdk) => sdk.name).join(', ');
      issues.push({
        severity: isFullyWired ? 'low' : 'medium',
        message: `${sdkNames} is listed in package.json but no initialization was found`,
        details: isFullyWired
          ? 'Another instrumentation route is wired, but this installed RUM SDK is never initialized, so it only adds dead dependency weight.'
          : 'The RUM SDK dependency is installed, but no initialization call was detected in the source files, so no real-user metrics are being collected.',
        recommendation: isFullyWired
          ? 'Initialize the SDK or remove the unused dependency.'
          : 'Initialize the SDK at application startup (e.g. datadogRum.init({...}) or injectSpeedInsights()).',
      });
    }

    const hasAnyUsage = scan.hasWebVitalsLibraryUsage || scan.hasNextReportingUsage;
    if (hasWebVitalsDependency && !scan.hasWebVitalsLibraryUsage) {
      issues.push({
        severity: isFullyWired ? 'low' : 'medium',
        message: 'web-vitals is listed in package.json but no metric handlers were found',
        details:
          'The web-vitals library is installed, but no onCLS/onINP/onLCP (or legacy getCLS/getFID) handler call was detected, so it measures nothing.',
        recommendation:
          'Register the metric handlers at application startup, e.g. onCLS(sendToAnalytics); onINP(sendToAnalytics); onLCP(sendToAnalytics), or remove the unused dependency.',
      });
    }

    if (!isFullyWired && hasAnyUsage) {
      const usageRouteNames = [
        ...(scan.hasWebVitalsLibraryUsage ? ['web-vitals'] : []),
        ...(scan.hasNextReportingUsage ? ['Next.js reportWebVitals'] : []),
      ].join(' and ');
      issues.push({
        severity: 'medium',
        message: 'Web Vitals are measured but do not appear to be reported anywhere',
        details: `${usageRouteNames} registers metric handlers, but no reporting signal (sendBeacon, analytics call, metrics endpoint) was found, so the measurements never leave the browser.`,
        recommendation:
          "Forward the collected metrics to an endpoint or analytics, e.g. navigator.sendBeacon('/vitals', JSON.stringify(metric)) inside the handler callback.",
      });
    }

    let score: number;
    if (isFullyWired) {
      score = issues.length === 0 ? 100 : 90;
    } else if (hasAnyUsage) {
      score = 75;
    } else {
      score = 60;
    }

    const detailLines = [
      ...wiredRouteNames.map(
        (name) => `${name} collects real-user performance metrics and reports them.`,
      ),
      ...issues.map((issue) => issue.message),
    ];

    const detectedRouteNames = [
      ...dedicatedRumSdks.map((sdk) => sdk.name),
      ...scan.initializedRumSdkNames.filter(
        (name) => !dedicatedRumSdks.some((sdk) => sdk.name === name),
      ),
      ...(hasWebVitalsDependency || scan.hasWebVitalsLibraryUsage ? ['web-vitals'] : []),
      ...(scan.hasNextReportingUsage ? ['Next.js reportWebVitals'] : []),
    ].join(', ');

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary: isFullyWired
        ? `Web Vitals/RUM instrumentation is configured (${wiredRouteNames.join(', ')}).`
        : `Web Vitals/RUM instrumentation (${detectedRouteNames}) is present but incompletely wired.`,
      details: detailLines.map((line) => `- ${line}`).join('\n'),
      issues,
    };
  }
}
