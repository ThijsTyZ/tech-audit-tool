import * as checker from 'license-checker-rseidelsohn';
import fs from 'node:fs';
import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { timeDependentCacheTtlMs } from '../../utils/resultCache';

export class LicenseAspect implements AuditAspect {
  public readonly id = 'license-check' as AspectId;
  public readonly name = 'License Compliance Check';
  public readonly cacheTtlMs = timeDependentCacheTtlMs;

  private readonly allowedLicenses = new Set([
    'MIT',
    'ISC',
    'Apache-2.0',
    'BSD-2-Clause',
    'BSD-3-Clause',
    'CC0-1.0',
    '0BSD',
    'Unlicense',
    'Python-2.0',
    'Zlib',
  ]);

  private readonly highRiskLicenses = new Set([
    'GPL-3.0',
    'GPL-2.0',
    'AGPL-3.0',
    'LGPL-3.0',
    'LGPL-2.1',
    'MPL-2.0',
    'EPL-1.0',
    'EPL-2.0',
  ]);

  public async run(context: AuditContext): Promise<AspectResult> {
    if (context.isPullRequestMode) {
      const changedFiles = await context.getChangedFiles();
      const hasDepChanges = changedFiles.some(
        (f) =>
          f.endsWith('package.json') || f.endsWith('package-lock.json') || f.endsWith('yarn.lock'),
      );
      if (!hasDepChanges) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'No dependency changes in this PR.',
          details: 'Skipped license check because package.json and lockfiles were not modified.',
          issues: [],
        };
      }
    }

    const issues: Array<AuditIssue> = [];
    let summary = '';
    let score = 100;

    // Determine start path (project root or monorepo root)
    // License checker needs to run where node_modules are
    const startPath = context.projectRoot;

    // Check if node_modules exists, otherwise this will fail
    try {
      fs.accessSync(path.join(startPath, 'node_modules'));
    } catch {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Skipped: node_modules not found. Please install dependencies first.',
        issues: [],
        details: 'Dependencies must be installed to check licenses.',
      };
    }

    const licenses = await this.checkLicenses(startPath);
    let totalDependencies = 0;

    // Merge defaults with user configuration
    const userAllowed = context.config.licenses?.allowed ?? [];
    const userHighRisk = context.config.licenses?.highRisk ?? [];

    const effectiveAllowed = new Set([...this.allowedLicenses, ...userAllowed]);
    const effectiveHighRisk = new Set([...this.highRiskLicenses, ...userHighRisk]);

    // Group issues by license type for cleaner reporting
    const licenseGroups: Record<string, Array<string>> = {};

    for (const [packageName, data] of Object.entries(licenses)) {
      totalDependencies++;
      // eslint-disable-next-line @typescript-eslint/no-unsafe-member-access
      const licenseType = this.extractLicense(data.licenses as string | Array<string> | undefined);
      const result = this.classifyLicense(
        packageName,
        licenseType,
        effectiveAllowed,
        effectiveHighRisk,
      );

      if (result.issue) {
        issues.push(result.issue);
        score -= result.deduction;
      }

      if (result.groupName) {
        const group = licenseGroups[result.groupName] ?? [];
        licenseGroups[result.groupName] = group;
        group.push(packageName);
      }
    }

    if (issues.length === 0) {
      summary = `All ${totalDependencies} dependencies use approved licenses.`;
    } else {
      const highRisk = issues.filter((issue) => issue.severity === 'high').length;
      summary = `Found ${issues.length} license issues (${highRisk} high risk) across ${totalDependencies} dependencies.`;
    }

    let details = `Scanned ${totalDependencies} dependencies.\n\n`;
    if (Object.keys(licenseGroups).length > 0) {
      details += '### High Risk Licenses Detected\n';
      for (const [license, packages] of Object.entries(licenseGroups)) {
        details += `- **${license}**: ${packages.join(', ')}\n`;
      }
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, score),
      summary,
      issues,
      details,
    };
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private checkLicenses(startPath: string): Promise<Record<string, any>> {
    return new Promise((resolve, reject) => {
      checker.init(
        {
          start: startPath,
          direct: false, // Check all dependencies (transitive)
          excludePrivatePackages: true, // Don't check internal packages
        },
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (error: Error | undefined | null, packages: Record<string, any>) => {
          if (error) {
            reject(error);
          } else {
            resolve(packages);
          }
        },
      );
    });
  }

  private classifyLicense(
    packageName: string,
    licenseType: string | null,
    effectiveAllowed: Set<string>,
    effectiveHighRisk: Set<string>,
  ): {
    readonly issue: AuditIssue | undefined;
    readonly deduction: number;
    readonly groupName: string | undefined;
  } {
    if (!licenseType) {
      return {
        issue: {
          severity: 'medium',
          message: `Package ${packageName} has unknown or missing license.`,
          filePath: 'package.json',
        },
        deduction: 2,
        groupName: undefined,
      };
    }

    const cleanLicense = this.normalizeLicense(licenseType);

    if (effectiveAllowed.has(cleanLicense)) {
      return { issue: undefined, deduction: 0, groupName: undefined };
    }

    if (effectiveHighRisk.has(cleanLicense) || this.isHighRisk(licenseType)) {
      return {
        issue: {
          severity: 'high',
          message: `Package ${packageName} uses high-risk license: ${licenseType}. Verify compatibility with your project.`,
          filePath: 'package.json',
          recommendation:
            'High-risk licenses (often "copyleft") may require you to open-source your code. If this is a mistake or you have an exemption, add this license to "licenses.allowed" in your .techauditrc.json. Otherwise, consider replacing this package.',
        },
        deduction: 10,
        groupName: cleanLicense,
      };
    }

    return {
      issue: {
        severity: 'low',
        message: `Package ${packageName} uses unapproved license: ${cleanLicense}.`,
        filePath: 'package.json',
        recommendation:
          'This license is not on your allowed list. Check if it is safe for your use case. If it is safe (e.g. permissive like MIT), add it to "licenses.allowed" in .techauditrc.json to suppress this warning.',
      },
      deduction: 1,
      groupName: undefined,
    };
  }

  private extractLicense(licenses: string | Array<string> | undefined): string | null {
    if (!licenses) {
      return null;
    }
    if (typeof licenses === 'string') {
      return licenses;
    }
    if (Array.isArray(licenses) && licenses.length > 0) {
      return licenses[0] || null;
    }
    return null;
  }

  private isHighRisk(license: string): boolean {
    const target = license.toLowerCase().replaceAll(/[^a-z0-9]/g, '');
    const patterns = ['gpl', 'agpl', 'lgpl', 'mpl', 'epl'];

    return patterns.some((p) => target.includes(p));
  }

  private normalizeLicense(license: string): string {
    // Many variants exist: normal text like MIT, or composite like MIT with wildcards
    let clean = license.replaceAll('*', '').replaceAll(/[()]/g, '');

    // Handle composite licenses logic
    if (clean.includes(' OR ')) {
      return clean.split(' OR ', 1)[0]?.trim() || clean;
    }
    if (clean.includes(' AND ')) {
      return clean.split(' AND ', 1)[0]?.trim() || clean;
    }

    // Normalize spaces to dashes for strict set matching
    clean = clean.replaceAll(/\s+/g, '-');

    // Handle "Apache-2.0" variations
    if (clean.toLowerCase().includes('apache') && clean.includes('2.0')) {
      return 'Apache-2.0';
    }
    if (clean.toLowerCase().includes('bsd')) {
      return 'BSD-3-Clause'; // Simplification? Maybe unsafe.
    }

    return clean.trim();
  }
}
