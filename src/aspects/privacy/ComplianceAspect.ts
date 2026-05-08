import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

function checkFilePresence(files: ReadonlyArray<string>, patterns: ReadonlyArray<string>): boolean {
  const lowerFiles = files.map((file) => file.toLowerCase());
  return patterns.some((pattern) =>
    lowerFiles.some((file) => file.includes(pattern.toLowerCase())),
  );
}

export class ComplianceAspect implements AuditAspect {
  public readonly id = 'compliance' as AspectId;
  public readonly name = 'Compliance & Legal';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Check for privacy policy
    const hasPrivacyPolicy = checkFilePresence(context.files, [
      'privacy.md',
      'privacy-policy',
      'privacy_policy',
      'privacypolicy',
    ]);
    if (!hasPrivacyPolicy) {
      issues.push({
        severity: 'medium',
        message: 'No privacy policy detected',
        recommendation:
          'Add a privacy policy document (PRIVACY.md or a /privacy-policy route) to comply with GDPR and other privacy regulations.',
      });
      score -= 8;
    }

    // Check for cookie consent library in dependencies
    let hasCookieConsent = false;
    let hasTrackingLibrary = false;
    const trackingLibraries: Array<string> = [];

    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as Record<string, unknown>;
      const allDependencies = {
        ...(packageJson['dependencies'] as Record<string, string> | undefined),
        ...(packageJson['devDependencies'] as Record<string, string> | undefined),
      };

      hasCookieConsent =
        'cookieconsent' in allDependencies ||
        'react-cookie-consent' in allDependencies ||
        'vue-cookieconsent' in allDependencies ||
        '@orestbida/cookieconsent' in allDependencies;

      const trackingPackages: ReadonlyArray<{ readonly name: string; readonly label: string }> = [
        { name: 'react-ga', label: 'Google Analytics (react-ga)' },
        { name: 'react-ga4', label: 'Google Analytics 4 (react-ga4)' },
        { name: '@segment/analytics-next', label: 'Segment' },
        { name: 'mixpanel-browser', label: 'Mixpanel' },
        { name: '@hotjar/browser', label: 'Hotjar' },
        { name: 'posthog-js', label: 'PostHog' },
        { name: 'amplitude-js', label: 'Amplitude' },
      ];

      for (const tracking of trackingPackages) {
        if (tracking.name in allDependencies) {
          hasTrackingLibrary = true;
          trackingLibraries.push(tracking.label);
        }
      }
    } catch {
      // No package.json
    }

    if (hasTrackingLibrary && !hasCookieConsent) {
      issues.push({
        severity: 'high',
        message: `Tracking libraries found without cookie consent: ${trackingLibraries.join(', ')}`,
        recommendation:
          'Add a cookie consent library (cookieconsent, react-cookie-consent) to get user consent before tracking.',
      });
      score -= 10;
    }

    if (hasTrackingLibrary) {
      issues.push({
        severity: 'info',
        message: `Analytics/tracking libraries detected: ${trackingLibraries.join(', ')}`,
        recommendation:
          'Document all tracking libraries and their data collection practices in your privacy policy.',
      });
    }

    // Check for accessibility testing library
    let hasA11yTesting = false;
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as Record<string, unknown>;
      const allDependencies = {
        ...(packageJson['dependencies'] as Record<string, string> | undefined),
        ...(packageJson['devDependencies'] as Record<string, string> | undefined),
      };
      hasA11yTesting =
        'axe-core' in allDependencies ||
        '@axe-core/react' in allDependencies ||
        'jest-axe' in allDependencies ||
        '@testing-library/jest-dom' in allDependencies ||
        'pa11y' in allDependencies;
    } catch {
      // No package.json
    }

    if (!hasA11yTesting) {
      issues.push({
        severity: 'low',
        message: 'No accessibility testing library detected',
        recommendation:
          'Add accessibility testing (axe-core, jest-axe, pa11y) to ensure compliance with WCAG standards.',
      });
      score -= 3;
    }

    // Check for audit logging pattern
    const hasAuditLog = checkFilePresence(context.files, [
      'audit-log',
      'auditlog',
      'audit_log',
      'activitylog',
      'activity-log',
    ]);
    if (!hasAuditLog) {
      issues.push({
        severity: 'low',
        message: 'No audit logging detected',
        recommendation:
          'Add audit logging for sensitive operations (user creation, data access, permission changes) to support compliance and security investigations.',
      });
      score -= 3;
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} compliance issue(s).`
          : 'No compliance issues detected.',
      details:
        'Checked for privacy policy, cookie consent, tracking libraries, accessibility testing, and audit logging.',
      issues,
    };
  }
}
