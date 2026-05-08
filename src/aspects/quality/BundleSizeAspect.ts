import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';

interface DependencyPackageJson {
  readonly name?: string;
  readonly module?: string;
  readonly exports?: unknown;
  readonly type?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
}

interface ProjectPackageJson {
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly devDependencies?: Readonly<Record<string, string>>;
}

interface DependencyAnalysis {
  readonly name: string;
  readonly sizeKb: number | undefined;
  readonly hasEsmSupport: boolean;
}

interface KnownProblematicPackage {
  readonly name: string;
  readonly severity: Severity;
  readonly message: string;
  readonly recommendation: string;
}

const largeDependencyThresholdKb = 100;
const sizePenaltyPerLargeDep = 5;
const noEsmPenalty = 3;
const knownPackagePenaltyHigh = 8;
const knownPackagePenaltyMedium = 5;

const knownProblematicPackages: ReadonlyArray<KnownProblematicPackage> = [
  {
    name: 'moment',
    severity: 'high',
    message: 'moment.js is a large library (>300KB) with no tree-shaking support',
    recommendation:
      'Replace with date-fns, dayjs, or Temporal API. moment.js includes all locales by default.',
  },
  {
    name: 'lodash',
    severity: 'medium',
    message: 'lodash (full build) does not support tree-shaking',
    recommendation:
      'Use lodash-es for ES module support, or import specific functions (e.g., lodash/get).',
  },
  {
    name: 'underscore',
    severity: 'medium',
    message: 'underscore.js is a legacy utility library without tree-shaking',
    recommendation: 'Replace with native JS methods or lodash-es.',
  },
  {
    name: 'jquery',
    severity: 'high',
    message: 'jQuery adds significant bundle size and is rarely needed in modern frameworks',
    recommendation: 'Use native DOM APIs or framework-specific alternatives.',
  },
  {
    name: 'rxjs-compat',
    severity: 'medium',
    message: 'rxjs-compat is a compatibility layer that increases bundle size',
    recommendation: 'Migrate to RxJS 6+ imports and remove rxjs-compat.',
  },
  {
    name: 'core-js',
    severity: 'medium',
    message: 'core-js polyfills can add significant bundle size',
    recommendation: 'Use targeted polyfills or configure browserslist to reduce polyfill scope.',
  },
  {
    name: 'bluebird',
    severity: 'medium',
    message: 'bluebird is unnecessary in modern environments with native Promise support',
    recommendation: 'Remove bluebird and use native Promises.',
  },
  {
    name: 'request',
    severity: 'medium',
    message: 'request is deprecated and large; it does not support tree-shaking',
    recommendation: 'Use fetch (native), undici, or axios instead.',
  },
];

export class BundleSizeAspect implements AuditAspect {
  public readonly id = 'bundle-size' as AspectId;
  public readonly name = 'Bundle Size Analysis';

  public async run(context: AuditContext): Promise<AspectResult> {
    if (context.isPullRequestMode) {
      const changedFiles = await context.getChangedFiles();
      const hasDepChanges = changedFiles.some(
        (file) =>
          file.endsWith('package.json') ||
          file.endsWith('package-lock.json') ||
          file.endsWith('yarn.lock') ||
          file.endsWith('pnpm-lock.yaml') ||
          file.endsWith('npm-shrinkwrap.json'),
      );
      if (!hasDepChanges) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'No dependency changes in this PR.',
          details:
            'Skipped bundle size analysis because package.json and lockfiles were not modified.',
          issues: [],
        };
      }
    }

    const hasPackageJson = await context.fileExists('package.json');
    if (!hasPackageJson) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'No package.json found.',
        details: 'Cannot analyze bundle size without package.json.',
        issues: [{ severity: 'critical', message: 'Missing package.json' }],
      };
    }

    const issues: Array<AuditIssue> = [];
    let score = 100;

    const packageJsonContent = await context.readFile('package.json');
    let projectPackageJson: ProjectPackageJson;
    try {
      projectPackageJson = JSON.parse(packageJsonContent) as ProjectPackageJson;
    } catch {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Invalid package.json.',
        details: 'Could not parse package.json.',
        issues: [{ severity: 'critical', message: 'Invalid package.json format' }],
      };
    }

    const dependencies = projectPackageJson.dependencies ?? {};
    const dependencyNames = Object.keys(dependencies);

    if (dependencyNames.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No production dependencies found.',
        details: 'No production dependencies to analyze for bundle size impact.',
        issues: [],
      };
    }

    const knownPenalty = this.checkKnownProblematicPackages(dependencyNames, issues);
    score -= knownPenalty;

    // Check for code splitting and image optimization
    const allDependencies = {
      ...dependencies,
      ...projectPackageJson.devDependencies,
    };
    const optimizationPenalty = this.checkOptimizationPatterns(
      allDependencies,
      dependencyNames,
      context,
      issues,
    );
    score -= optimizationPenalty;

    const hasNodeModules = await context.fileExists('node_modules');
    if (hasNodeModules) {
      const analysisResults = await this.analyzeDependencies(context, dependencyNames);
      const hasSizeEstimationFailure = analysisResults.some((dep) => dep.sizeKb === undefined);

      if (hasSizeEstimationFailure) {
        issues.push({
          severity: 'info',
          message:
            'Size estimation failed for some dependencies (du command unavailable or returned an error)',
          recommendation:
            'Ensure the `du` command is available on this system for accurate size analysis.',
        });
      }

      const sizePenalty = hasSizeEstimationFailure
        ? 0
        : this.checkLargeDependencies(analysisResults, issues);
      const esmPenalty = this.checkEsmSupport(analysisResults, issues);
      const totalSizeKb = hasSizeEstimationFailure
        ? undefined
        : this.calculateTotalSize(analysisResults);

      score -= sizePenalty + esmPenalty;

      const largeDeps = hasSizeEstimationFailure
        ? []
        : analysisResults.filter(
            (dep) => dep.sizeKb !== undefined && dep.sizeKb > largeDependencyThresholdKb,
          );
      const noEsmDeps = analysisResults.filter((dep) => !dep.hasEsmSupport);

      return {
        aspectId: this.id,
        aspectName: this.name,
        score: Math.max(0, score),
        summary: this.buildSummary(issues.length, dependencyNames.length),
        details: this.buildDetails(
          dependencyNames.length,
          largeDeps.length,
          noEsmDeps.length,
          totalSizeKb,
        ),
        issues,
      };
    }

    issues.push({
      severity: 'info',
      message: 'node_modules not found; size analysis skipped',
      recommendation: 'Run `npm install` to enable full bundle size analysis.',
    });

    return {
      aspectId: this.id,
      aspectName: this.name,
      score: Math.max(0, score),
      summary: this.buildSummary(issues.length, dependencyNames.length),
      details: `Analyzed ${dependencyNames.length.toString()} production dependencies (size analysis skipped — node_modules not installed).`,
      issues,
    };
  }

  private checkOptimizationPatterns(
    allDependencies: Readonly<Record<string, string>>,
    _dependencyNames: ReadonlyArray<string>,
    context: AuditContext,
    issues: Array<AuditIssue>,
  ): number {
    let penalty = 0;

    // Check for React apps without code splitting
    const isReactApp =
      'react' in allDependencies || 'next' in allDependencies || 'gatsby' in allDependencies;
    const isLargeApp =
      context.files.filter((file) => file.endsWith('.tsx') || file.endsWith('.jsx')).length > 20;

    if (isReactApp && isLargeApp) {
      const hasDynamicImports = context.files.some(
        (file) => file.endsWith('.tsx') || file.endsWith('.jsx'),
      );
      // Note: full dynamic import detection would need file content scanning;
      // this is a dependency-level heuristic check
      const hasNextJs = 'next' in allDependencies;
      if (!hasNextJs) {
        issues.push({
          severity: 'low',
          message: 'Large React app may benefit from code splitting',
          recommendation:
            'Use React.lazy() and dynamic import() for route-level code splitting to reduce initial bundle size.',
        });
        penalty += 3;
      }
    }

    // Check for image optimization
    if (isReactApp) {
      const hasImageOptimization =
        'next' in allDependencies ||
        'sharp' in allDependencies ||
        'imagemin' in allDependencies ||
        '@squoosh/lib' in allDependencies ||
        'next-optimized-images' in allDependencies;

      const hasImageFiles = context.files.some((file) => {
        const lower = file.toLowerCase();
        return (
          lower.endsWith('.png') ||
          lower.endsWith('.jpg') ||
          lower.endsWith('.jpeg') ||
          lower.endsWith('.webp')
        );
      });

      if (hasImageFiles && !hasImageOptimization) {
        issues.push({
          severity: 'low',
          message: 'No image optimization detected',
          recommendation:
            'Add image optimization (next/image, sharp, imagemin) to reduce image payload and improve loading performance.',
        });
        penalty += 3;
      }
    }

    return penalty;
  }

  private checkKnownProblematicPackages(
    dependencyNames: ReadonlyArray<string>,
    issues: Array<AuditIssue>,
  ): number {
    let penalty = 0;
    const dependencySet = new Set(dependencyNames);

    for (const knownPackage of knownProblematicPackages) {
      if (dependencySet.has(knownPackage.name)) {
        issues.push({
          severity: knownPackage.severity,
          message: knownPackage.message,
          filePath: 'package.json',
          recommendation: knownPackage.recommendation,
        });
        penalty +=
          knownPackage.severity === 'high' ? knownPackagePenaltyHigh : knownPackagePenaltyMedium;
      }
    }

    return penalty;
  }

  private async analyzeDependencies(
    context: AuditContext,
    dependencyNames: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<DependencyAnalysis>> {
    const maxConcurrency = 8;

    return this.analyzeDependenciesWithConcurrencyLimit(context, dependencyNames, maxConcurrency);
  }

  private async analyzeDependenciesWithConcurrencyLimit(
    context: AuditContext,
    dependencyNames: ReadonlyArray<string>,
    maxConcurrency: number,
  ): Promise<ReadonlyArray<DependencyAnalysis>> {
    const results: Array<DependencyAnalysis> = [];
    let nextIndex = 0;

    const runWorker = async (): Promise<void> => {
      while (nextIndex < dependencyNames.length) {
        const currentIndex = nextIndex;
        nextIndex += 1;

        const name = dependencyNames[currentIndex];
        if (name === undefined) {
          continue;
        }

        const dependencyAnalysis = await this.analyzeSingleDependency(context, name);

        if (dependencyAnalysis !== undefined) {
          results.push(dependencyAnalysis);
        }
      }
    };

    const workerCount = Math.min(maxConcurrency, dependencyNames.length);
    const workers = Array.from({ length: workerCount }, () => runWorker());
    await Promise.all(workers);

    return results;
  }

  private async analyzeSingleDependency(
    context: AuditContext,
    name: string,
  ): Promise<DependencyAnalysis | undefined> {
    const depPackageJsonPath = path.join('node_modules', name, 'package.json');
    const depExists = await context.fileExists(depPackageJsonPath);

    if (!depExists) {
      return undefined;
    }

    const depPackageJson = await this.readDependencyPackageJson(context, depPackageJsonPath);
    if (depPackageJson === undefined) {
      return undefined;
    }

    const hasEsmSupport = this.detectEsmSupport(depPackageJson);
    const sizeKb = await this.estimateDependencySize(context, name);

    return { name, sizeKb, hasEsmSupport };
  }

  private async readDependencyPackageJson(
    context: AuditContext,
    packageJsonPath: string,
  ): Promise<DependencyPackageJson | undefined> {
    try {
      const content = await context.readFile(packageJsonPath);
      return JSON.parse(content) as DependencyPackageJson;
    } catch {
      return undefined;
    }
  }

  private detectEsmSupport(packageJson: DependencyPackageJson): boolean {
    if (packageJson.module !== undefined) {
      return true;
    }

    if (packageJson.type === 'module') {
      return true;
    }

    if (packageJson.exports !== undefined) {
      return this.hasImportCondition(packageJson.exports);
    }

    return false;
  }

  private hasImportCondition(value: unknown): boolean {
    if (typeof value !== 'object' || value === null) {
      return false;
    }

    const record = value as Record<string, unknown>;

    if ('import' in record) {
      return true;
    }

    return Object.values(record).some((nested) => this.hasImportCondition(nested));
  }

  private async estimateDependencySize(
    context: AuditContext,
    name: string,
  ): Promise<number | undefined> {
    try {
      const depPath = path.join('node_modules', name);
      const output = await context.execCommandWithArgs('du', ['-sk', depPath]);
      const match = /^(\d+)/.exec(output.trim());

      if (match?.[1] !== undefined) {
        return Number.parseInt(match[1], 10);
      }
    } catch {
      // Command execution failed (e.g., not found, permission denied)
    }

    return undefined;
  }

  private checkLargeDependencies(
    analysisResults: ReadonlyArray<DependencyAnalysis>,
    issues: Array<AuditIssue>,
  ): number {
    let penalty = 0;

    for (const dep of analysisResults) {
      if (dep.sizeKb !== undefined && dep.sizeKb > largeDependencyThresholdKb) {
        issues.push({
          severity: 'medium',
          message: `Large dependency: ${dep.name} (${dep.sizeKb.toString()}KB)`,
          filePath: 'package.json',
          recommendation: `Consider alternatives or check if ${dep.name} supports tree-shaking.`,
        });
        penalty += sizePenaltyPerLargeDep;
      }
    }

    return penalty;
  }

  private checkEsmSupport(
    analysisResults: ReadonlyArray<DependencyAnalysis>,
    issues: Array<AuditIssue>,
  ): number {
    let penalty = 0;

    for (const dep of analysisResults) {
      if (!dep.hasEsmSupport) {
        issues.push({
          severity: 'low',
          message: `No ES module support: ${dep.name} (no tree-shaking)`,
          filePath: 'package.json',
          recommendation: `Check if an ESM version of ${dep.name} is available.`,
        });
        penalty += noEsmPenalty;
      }
    }

    return penalty;
  }

  private calculateTotalSize(analysisResults: ReadonlyArray<DependencyAnalysis>): number {
    return analysisResults.reduce((total, dep) => total + (dep.sizeKb ?? 0), 0);
  }

  private buildSummary(issueCount: number, depCount: number): string {
    if (issueCount === 0) {
      return `All ${depCount.toString()} production dependencies look good for bundle size.`;
    }
    return `Found ${issueCount.toString()} bundle size concern(s) across ${depCount.toString()} production dependencies.`;
  }

  private buildDetails(
    depCount: number,
    largeDeps: number,
    noEsmDeps: number,
    totalSizeKb: number | undefined,
  ): string {
    const parts: Array<string> = [`Analyzed ${depCount.toString()} production dependencies.`];

    if (totalSizeKb === undefined) {
      parts.push('Size estimation unavailable (du command failed).');
    } else {
      parts.push(`Total estimated dependency size: ${totalSizeKb.toString()}KB.`);
    }

    if (largeDeps > 0) {
      parts.push(
        `Found ${largeDeps.toString()} large dependenc${largeDeps === 1 ? 'y' : 'ies'} (>${largeDependencyThresholdKb.toString()}KB).`,
      );
    }

    if (noEsmDeps > 0) {
      parts.push(
        `Found ${noEsmDeps.toString()} dependenc${noEsmDeps === 1 ? 'y' : 'ies'} without ES module support.`,
      );
    }

    return parts.join(' ');
  }
}
