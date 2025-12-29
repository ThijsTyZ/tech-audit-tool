import * as checker from 'license-checker-rseidelsohn';
import path from 'path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

// Using any to bypass strict type matching with the library's internal types
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type LicenseData = any;

export class LicenseAspect implements AuditAspect {
  id = 'license-check' as AspectId;
  name = 'License Compliance Check';

  private allowedLicenses = new Set([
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

  private highRiskLicenses = new Set([
    'GPL-3.0',
    'GPL-2.0',
    'AGPL-3.0',
    'LGPL-3.0',
    'LGPL-2.1',
    'MPL-2.0',
    'EPL-1.0',
    'EPL-2.0',
  ]);

  async run(context: AuditContext): Promise<AspectResult> {
    const issues: AuditIssue[] = [];
    let summary = '';
    let score = 100;

    // Determine start path (project root or monorepo root)
    // License checker needs to run where node_modules are
    const startPath = context.projectRoot;

    // Check if node_modules exists, otherwise this will fail
    try {
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require('fs').accessSync(path.join(startPath, 'node_modules'));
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
    let totalDeps = 0;

    // Group issues by license type for cleaner reporting
    const licenseGroups: Record<string, string[]> = {};

    for (const [pkgName, data] of Object.entries(licenses)) {
      totalDeps++;
      const licenseType = this.extractLicense(data.licenses);

      if (!licenseType) {
        issues.push({
          severity: 'medium',
          message: `Package ${pkgName} has unknown or missing license.`,
          filePath: 'package.json',
        });
        score -= 2;
        continue;
      }

      // Check against high-risk patterns first (more robust than exact match)
      if (this.isHighRisk(licenseType)) {
        issues.push({
          severity: 'high',
          message: `Package ${pkgName} uses high-risk license: ${licenseType}. Verify compatibility with your project.`,
          filePath: 'package.json',
        });
        score -= 10;

        // Use normalized name for grouping if possible, or just raw
        const groupName = this.normalizeLicense(licenseType);
        if (!licenseGroups[groupName]) licenseGroups[groupName] = [];
        licenseGroups[groupName].push(pkgName);
        continue;
      }

      const cleanLicense = this.normalizeLicense(licenseType);

      if (!this.allowedLicenses.has(cleanLicense)) {
        issues.push({
          severity: 'low',
          message: `Package ${pkgName} uses unapproved license: ${cleanLicense}.`,
          filePath: 'package.json',
        });
        score -= 1;
      }
    }

    if (issues.length === 0) {
      summary = `All ${totalDeps} dependencies use approved licenses.`;
    } else {
      const highRisk = issues.filter((i) => i.severity === 'high').length;
      summary = `Found ${issues.length} license issues (${highRisk} high risk) across ${totalDeps} dependencies.`;
    }

    let details = `Scanned ${totalDeps} dependencies.\n\n`;
    if (Object.keys(licenseGroups).length > 0) {
      details += '### High Risk Licenses Detected\n';
      for (const [lic, pkgs] of Object.entries(licenseGroups)) {
        details += `- **${lic}**: ${pkgs.join(', ')}\n`;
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

  private checkLicenses(startPath: string): Promise<Record<string, LicenseData>> {
    return new Promise((resolve, reject) => {
      checker.init(
        {
          start: startPath,
          direct: false, // Check all dependencies (transitive)
          excludePrivatePackages: true, // Don't check internal packages
        },
        (err: Error, packages: Record<string, LicenseData>) => {
          if (err) {
            reject(err);
          } else {
            resolve(packages);
          }
        },
      );
    });
  }

  private extractLicense(licenses: string | string[] | undefined): string | null {
    if (!licenses) return null;
    if (typeof licenses === 'string') return licenses;
    if (Array.isArray(licenses) && licenses.length > 0) return licenses[0] || null;
    return null;
  }

  private isHighRisk(license: string): boolean {
    const normalize = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
    const target = normalize(license);

    // Check known high risk identifiers (loose matching)
    // GPL, AGPL, LGPL are the main ones to watch out for
    const patterns = ['gpl', 'agpl', 'lgpl', 'mpl', 'epl'];

    // Exclude potential false positives if needed (e.g. "Simulated-GPL" if that existed)
    // But usually presence of 'gpl' is enough to warrant a check
    return patterns.some((p) => target.includes(p));
  }

  private normalizeLicense(license: string): string {
    // Many variants exist: "MIT", "MIT*", "(MIT OR Apache-2.0)", etc.
    let clean = license.replace(/\*/g, '').replace(/[()]/g, '');

    // Handle AND/OR - usually taking the first is "okay" for simply categorizing as allowed if listed
    // But for rejection, isHighRisk caught the dangerous ones already.
    if (clean.includes(' OR ')) return clean.split(' OR ')[0]?.trim() || clean;
    if (clean.includes(' AND ')) return clean.split(' AND ')[0]?.trim() || clean;

    // Normalize spaces to dashes for strict set matching
    clean = clean.replace(/\s+/g, '-');

    // Handle "Apache-2.0" variations
    if (clean.toLowerCase().includes('apache') && clean.includes('2.0')) return 'Apache-2.0';
    if (clean.toLowerCase().includes('bsd')) return 'BSD-3-Clause'; // Simplification? Maybe unsafe.

    return clean.trim();
  }
}
