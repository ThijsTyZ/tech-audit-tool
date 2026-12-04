import { exec, spawn } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import {
  createProjectCommandEnvironment,
  explicitlyPassedNames,
} from '../../utils/projectCommandEnvironment';
import { timeDependentCacheTtlMs } from '../../utils/resultCache';

const execAsync = promisify(exec);

// NPM Output Interfaces
interface NpmAuditJson {
  metadata: {
    vulnerabilities: {
      info: number;
      low: number;
      moderate: number;
      high: number;
      critical: number;
      total: number;
    };
  };
  vulnerabilities: Record<
    string,
    {
      name: string;
      severity: string;
      via: Array<string> | Array<{ title: string; source: number; url: string }>; // audit-disable-line
      effects: Array<string>;
      range: string;
      nodes: Array<string>;
      fixAvailable: boolean | { name: string; version: string; isSemVerMajor: boolean };
    }
  >;
}

// Yarn Classic Output Interfaces (NDJSON)
interface YarnClassicAuditAdvisory {
  type: 'auditAdvisory';
  data: {
    resolution: { id: number; path: string }; // audit-disable-line
    advisory: {
      items: Array<{
        id: number; // audit-disable-line
        url: string; // audit-disable-line
        title: string;
        severity: string;
        vulnerable_versions: string;
        patched_versions: string;
        recommendation: string;
        module_name: string;
      }>;
      module_name: string;
      title: string;
      severity: string;
      vulnerable_versions: string;
      patched_versions: string;
      recommendation: string;
      url: string; // audit-disable-line
    };
  };
}

interface YarnClassicAuditSummary {
  type: 'auditSummary';
  data: {
    vulnerabilities: {
      info: number;
      low: number;
      moderate: number;
      high: number;
      critical: number;
    };
  };
}

// Yarn Berry Output Interface (NDJSON)
// Usage: yarn npm audit --json
interface YarnBerryAuditAdvisory {
  value: string; // package name
  children: {
    ID: number | string;
    Issue: string;
    URL?: string;
    Severity: string;
    'Vulnerable Versions': string;
    'Tree Versions': Array<string>;
    Dependents: Array<string>;
  };
}
type YarnClassicAuditLine = YarnClassicAuditAdvisory | YarnClassicAuditSummary | { type: string };

interface ReportAdvisory {
  moduleName: string;
  severity: string;
  vulnerableVersions: string;
  title: string;
  recommendation: string;
}

interface VulnerabilityCounts {
  info: number;
  low: number;
  moderate: number;
  high: number;
  critical: number;
}

// Helper to check for yarn berry objects
function isYarnBerryAdvisory(object: unknown): object is YarnBerryAuditAdvisory {
  if (typeof object !== 'object' || object === null) {
    return false;
  }
  const typed = object as { value?: unknown; children?: unknown };

  if (typeof typed.value !== 'string' || typeof typed.children !== 'object' || !typed.children) {
    return false;
  }

  const children = typed.children as { Severity?: unknown; Issue?: unknown };
  return typeof children.Severity === 'string'; // Duck-typing enough to identify
}

export class NpmAuditAspect implements AuditAspect {
  public readonly id = 'npm-audit' as AspectId;
  public readonly name = 'NPM/Yarn Security Audit';
  public readonly cacheTtlMs = timeDependentCacheTtlMs;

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
          details: 'Skipped NPM audit because package.json and lockfiles were not modified.',
          issues: [],
        };
      }
    }

    const lockfileInfo = await this.detectLockfile(context);

    if (lockfileInfo.isMissing) {
      return this.reportMissingLockfile();
    }

    try {
      if (lockfileInfo.type === 'yarn') {
        // For Yarn (especially Berry workspaces), we should run the audit in the project directory (leaf),
        // not necessarily where the lockfile is. Yarn resolution handles the rest.
        return await this.runYarnAudit(
          context.projectRoot,
          lockfileInfo.root !== context.projectRoot, // still indicates if we are in a monorepo child
        );
      }
      return await this.runNpmAudit(lockfileInfo.root, lockfileInfo.root !== context.projectRoot);
    } catch (error) {
      return this.reportExecutionError(error);
    }
  }

  private async detectLockfile(
    context: AuditContext,
  ): Promise<{ type: 'npm' | 'yarn'; root: string; isMissing: boolean }> {
    let auditRoot = context.projectRoot;
    let hasYarnLock = await context.fileExists('yarn.lock');
    let hasPackageLock = await context.fileExists('package-lock.json');

    // If no lockfiles in project root, and we are in a monorepo, check the root
    if (!hasYarnLock && !hasPackageLock && context.monorepoRoot) {
      try {
        await fs.access(path.join(context.monorepoRoot, 'yarn.lock'));
        hasYarnLock = true;
        auditRoot = context.monorepoRoot;
      } catch {
        // No yarn.lock in root
      }

      if (!hasYarnLock) {
        try {
          await fs.access(path.join(context.monorepoRoot, 'package-lock.json'));
          hasPackageLock = true;
          auditRoot = context.monorepoRoot;
        } catch {
          // No package-lock.json in root
        }
      }
    }

    if (!hasYarnLock && !hasPackageLock) {
      return { type: 'npm', root: '', isMissing: true };
    }

    return {
      type: hasYarnLock ? 'yarn' : 'npm',
      root: auditRoot,
      isMissing: false,
    };
  }

  private reportMissingLockfile(): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 50,
      summary: 'No lockfile found.',
      details:
        'Neither package-lock.json nor yarn.lock was found. Security audit cannot be performed.',
      issues: [
        {
          severity: 'high',
          message: 'Missing lockfile',
          recommendation:
            'Commit a package-lock.json or yarn.lock file to ensure deterministic dependencies.',
        },
      ],
    };
  }

  private reportExecutionError(error: unknown): AspectResult {
    return {
      aspectId: this.id,
      aspectName: this.name,
      score: 0,
      summary: 'Failed to run security audit.',
      details: `Error: ${(error as Error).message}`,
      issues: [
        {
          severity: 'critical',
          message: 'Could not execute security audit.',
          recommendation: 'Ensure npm/yarn is installed and lockfiles are valid.',
        },
      ],
    };
  }

  private async getYarnVersion(cwd: string): Promise<number> {
    try {
      const { stdout } = await execAsync('yarn -v', {
        cwd,
        encoding: 'utf8',
        env: createProjectCommandEnvironment(),
      });
      return Number.parseInt(stdout.trim().split('.', 1)[0] || '1', 10);
    } catch {
      return 1; // Default to classic if check fails
    }
  }

  private async runYarnAudit(cwd: string, isMonorepoRoot: boolean): Promise<AspectResult> {
    const yarnMajorVersion = await this.getYarnVersion(cwd);
    const isBerry = yarnMajorVersion >= 2;
    const command = isBerry ? 'yarn npm audit --json --recursive' : 'yarn audit --json';

    let outputStdout = '';

    let details = `Detected **yarn.lock**${isMonorepoRoot ? ' (in monorepo root)' : ''}.\n`;
    details += `Yarn version: ${yarnMajorVersion} (${isBerry ? 'Berry' : 'Classic'}). Running \`${command}\`...\n\n`;

    // Aggressively sanitize environment to prevent npm/yarn context pollution
    const sanitizedEnvironment: NodeJS.ProcessEnv = {};
    const keysToExclude = new Set(['INIT_CWD', 'PROJECT_CWD', 'NODE_OPTIONS']);
    // Start from the project-command allowlist: yarn runs the project's own release
    // (`yarnPath`) and plugins, so it must not see the tool's secrets.
    const projectEnvironment = createProjectCommandEnvironment();
    // Names the user passed on explicitly (TECH_AUDIT_PASS_ENV=YARN_NPM_AUTH_TOKEN) stay.
    const passedNames = explicitlyPassedNames();

    for (const key of Object.keys(projectEnvironment)) {
      if (passedNames.has(key)) {
        sanitizedEnvironment[key] = projectEnvironment[key];
        continue;
      }
      if (
        key.startsWith('npm_') ||
        key.startsWith('NPM_') ||
        key.startsWith('YARN_') ||
        key.startsWith('BERRY_') ||
        keysToExclude.has(key)
      ) {
        continue;
      }
      sanitizedEnvironment[key] = projectEnvironment[key];
    }

    // Ensure critical system variables are preserved for Yarn to function
    // (HOME is needed for config/cache, USER/SHELL for context, TMPDIR for temp files)
    const preserveKeys = [
      'PATH',
      'HOME',
      'USER',
      'SHELL',
      'TMPDIR',
      'SystemDrive',
      'SystemRoot',
      'TEMP',
      'TMP',
    ];
    for (const pKey of preserveKeys) {
      if (projectEnvironment[pKey]) {
        sanitizedEnvironment[pKey] = projectEnvironment[pKey];
      }
    }

    // Explicitly set FORCE_COLOR to 0 to avoid escape codes if that was an issue (though we want JSON)
    sanitizedEnvironment['FORCE_COLOR'] = '0';

    try {
      const parts = command.split(' ');
      const bin = parts[0] || 'yarn';
      const commandArguments = parts.slice(1);

      await new Promise<void>((resolve, reject) => {
        // eslint-disable-next-line sonarjs/os-command
        const child = spawn(bin, commandArguments, {
          cwd,
          shell: true,
          env: sanitizedEnvironment,
        });

        // Spawn defaults to stdio: 'pipe', so stdout/stderr are available.
        child.stdout.on('data', (chunk: Buffer) => {
          outputStdout += chunk.toString();
        });

        // We aren't actively using stderr for the report, but we could log it if needed.
        // For now, we just bind it to avoid potential buffer filling issues if it gets huge,
        // although we are technically ignoring the content to satisfy linter 'no-unused-vars'.
        child.stderr.on('data', () => {
          // no-op to drain buffer
        });

        child.on('close', (code: number | null) => {
          // Only resolve if code is 0 OR we have output (since yarn audit returns non-zero on vuln found)
          if (outputStdout.length > 0) {
            resolve();
          } else if (code === 0) {
            resolve();
          } else {
            reject(new Error(`Process exited with code ${code} and no stdout`));
          }
        });

        child.on('error', (error: Error) => {
          reject(error);
        });
      });
    } catch (error: unknown) {
      // If the command failed to execute (not just returned vulnerabilities), return error
      return this.reportExecutionError(error);
    }

    const { vulnCounts, advisories } = this.processYarnOutput(outputStdout, isBerry);
    const {
      score,
      summary,
      issues,
      details: resultDetails,
    } = this.calculateResult(
      vulnCounts,
      advisories,
      isBerry
        ? 'Try `yarn npm audit fix` (if available) or `yarn up [package]`.'
        : "Run 'yarn audit fix' is not natively supported in v1. Try upgrading packages manually or use 'npm-audit-fix' tools.",
    );

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details: details + resultDetails,
      issues,
    };
  }

  private processYarnOutput(
    stdout: string,
    isBerry: boolean,
  ): { vulnCounts: VulnerabilityCounts; advisories: Array<ReportAdvisory> } {
    const lines = stdout.trim().split('\n');
    let vulnCounts = { info: 0, low: 0, moderate: 0, high: 0, critical: 0 };
    const advisories: Array<ReportAdvisory> = [];

    for (const line of lines) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line) as Record<string, unknown>;

        if (isBerry && isYarnBerryAdvisory(parsed)) {
          this.processYarnBerryLine(parsed, vulnCounts, advisories);
        } else if (!isBerry) {
          const classicParsed = parsed as YarnClassicAuditLine;
          if (classicParsed.type === 'auditSummary') {
            vulnCounts = (classicParsed as YarnClassicAuditSummary).data.vulnerabilities;
          } else if (classicParsed.type === 'auditAdvisory') {
            const adv = (classicParsed as YarnClassicAuditAdvisory).data.advisory;
            advisories.push({
              moduleName: adv.module_name,
              severity: adv.severity,
              vulnerableVersions: adv.vulnerable_versions,
              title: adv.title,
              recommendation: adv.recommendation,
            });
          }
        }
      } catch {
        // Ignore parse errors
      }
    }
    return { vulnCounts, advisories };
  }

  private processYarnBerryLine(
    parsed: YarnBerryAuditAdvisory,
    vulnCounts: VulnerabilityCounts,
    advisories: Array<ReportAdvisory>,
  ): void {
    const sev = parsed.children.Severity.toLowerCase();
    switch (sev) {
      case 'info': {
        vulnCounts.info++;
        break;
      }
      case 'low': {
        vulnCounts.low++;
        break;
      }
      case 'moderate': {
        vulnCounts.moderate++;
        break;
      }
      case 'high': {
        vulnCounts.high++;
        break;
      }
      case 'critical': {
        {
          vulnCounts.critical++;
          // No default
        }
        break;
      }
      default: {
        // Unknown severity, ignore
        break;
      }
    }

    advisories.push({
      moduleName: parsed.value,
      severity: parsed.children.Severity,
      vulnerableVersions: parsed.children['Vulnerable Versions'],
      title: parsed.children.Issue || 'Vulnerability',
      recommendation: 'Use `yarn up` to upgrade packages.',
    });
  }

  private async runNpmAudit(cwd: string, isMonorepoRoot: boolean): Promise<AspectResult> {
    const details = `Detected **package-lock.json**${isMonorepoRoot ? ' (in monorepo root)' : ''}. Running \`npm audit\`...\n\n`;

    const { stdout } = (await execAsync('npm audit --json', {
      encoding: 'utf8',
      cwd,
      env: createProjectCommandEnvironment(),
    }).catch((error: unknown) => {
      const executionError = error as { stdout?: string };
      if (executionError.stdout) return executionError;
      throw error;
    })) as { stdout: string };

    const auditResult = JSON.parse(stdout) as NpmAuditJson;
    const { vulnCounts, advisories } = this.processNpmOutput(auditResult);

    const {
      score,
      summary,
      issues,
      details: resultDetails,
    } = this.calculateResult(
      vulnCounts,
      advisories,
      'Run `npm audit fix` to attempt automatic resolution.',
    );

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details: details + resultDetails,
      issues,
    };
  }

  private processNpmOutput(auditResult: NpmAuditJson): {
    vulnCounts: VulnerabilityCounts;
    advisories: Array<ReportAdvisory>;
  } {
    const vulns = auditResult.metadata.vulnerabilities;
    const vulnCounts: VulnerabilityCounts = {
      info: vulns.info,
      low: vulns.low,
      moderate: vulns.moderate,
      high: vulns.high,
      critical: vulns.critical,
    };

    const advisories: Array<ReportAdvisory> = [];
    for (const v of Object.values(auditResult.vulnerabilities)) {
      const viaInfo = Array.isArray(v.via)
        ? v.via.map((item) => (typeof item === 'string' ? item : item.title)).join(', ')
        : 'Unknown';

      const recommendation =
        typeof v.fixAvailable === 'object'
          ? `Update ${v.name} to ${v.fixAvailable.name} ${v.fixAvailable.version}`
          : `Run 'npm audit fix' to attempt automatic resolution.`;

      advisories.push({
        moduleName: v.name,
        severity: v.severity,
        vulnerableVersions: v.range,
        title: viaInfo,
        recommendation,
      });
    }

    return { vulnCounts, advisories };
  }

  private buildVulnerabilityTable(
    advisories: ReadonlyArray<ReportAdvisory>,
    defaultRecommendation: string,
  ): { readonly tableDetails: string; readonly issues: Array<AuditIssue> } {
    const issues: Array<AuditIssue> = [];
    let tableDetails = `### Vulnerability Details\n\n`;
    tableDetails += `| Package | Severity | Version Range | Advisory |\n`;
    tableDetails += `|---|---|---|---|\n`;

    for (const advisory of advisories) {
      tableDetails += `| \`${advisory.moduleName}\` | **${advisory.severity.toUpperCase()}** | \`${advisory.vulnerableVersions}\` | ${advisory.title} |\n`;

      if (advisory.severity === 'critical' || advisory.severity === 'high') {
        const severityLevel: Severity = advisory.severity === 'critical' ? 'critical' : 'high';
        issues.push({
          severity: severityLevel,
          message: `[${advisory.severity.toUpperCase()}] Vulnerability in package '${advisory.moduleName}'`,
          details: `Advisory: ${advisory.title}\nAffected versions: ${advisory.vulnerableVersions}\nRecommendation: ${advisory.recommendation || defaultRecommendation}`,
          recommendation: advisory.recommendation || defaultRecommendation,
        });
      }
    }

    return { tableDetails, issues };
  }

  private calculateResult(
    vulns: VulnerabilityCounts,
    advisories: Array<ReportAdvisory>,
    defaultRecommendation: string,
  ): { score: number; summary: string; issues: Array<AuditIssue>; details: string } {
    let score = 100;
    let details = `**Summary:**\n`;
    details += `- Critical: ${vulns.critical}\n`;
    details += `- High: ${vulns.high}\n`;
    details += `- Moderate: ${vulns.moderate}\n`;
    details += `- Low: ${vulns.low}\n\n`;

    const totalVulns = vulns.critical + vulns.high + vulns.moderate + vulns.low + vulns.info;

    if (totalVulns === 0) {
      return { score, summary: 'No vulnerabilities found.', issues: [], details };
    }

    const summary = `Found ${totalVulns} vulnerabilities (${vulns.critical} critical, ${vulns.high} high).`;
    score -= vulns.critical * 30 + vulns.high * 15 + vulns.moderate * 5 + vulns.low;

    let issues: Array<AuditIssue> = [];
    if (advisories.length > 0) {
      const table = this.buildVulnerabilityTable(advisories, defaultRecommendation);
      details += table.tableDetails;
      issues = table.issues;
    }

    return { score: Math.max(0, score), summary, issues, details };
  }
}
