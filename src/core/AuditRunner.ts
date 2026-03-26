import {
  type AuditAspect,
  type AuditResult,
  type AspectResult,
  type AuditContext,
  type AuditCategory,
  type AspectId,
} from '../types';

export const defaultCategoryWeights: Readonly<Record<AuditCategory, number>> = {
  architecture: 1,
  eslint: 1,
  process: 1,
  quality: 1,
  security: 2,
  typescript: 1,
};

export class AuditRunner {
  private readonly aspects: Array<AuditAspect> = [];
  private readonly aspectCategories = new Map<AspectId, AuditCategory>();

  public registerAspect(aspect: AuditAspect, category?: AuditCategory): void {
    this.aspects.push(aspect);
    if (category !== undefined) {
      this.aspectCategories.set(aspect.id, category);
    }
  }

  public async run(context: AuditContext): Promise<AuditResult> {
    const results: Array<AspectResult> = [];

    console.log(`Starting audit with ${this.aspects.length.toString()} aspects...`);

    for (const aspect of this.aspects) {
      try {
        console.log(`Running aspect: ${aspect.name}...`);
        const result = await aspect.run(context);
        results.push(result);
      } catch (error) {
        console.error(`Error running aspect ${aspect.name}:`, error);
        results.push({
          aspectId: aspect.id,
          aspectName: aspect.name,
          score: 0,
          summary: 'Error executing aspect',
          details: error instanceof Error ? error.message : String(error),
          issues: [{ severity: 'critical', message: 'Aspect execution failed' }],
        });
      }
    }

    const overallScore = this.computeWeightedScore(results, context);

    let projectName = 'Unknown Project';
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as { name?: string };
      if (packageJson.name) {
        projectName = packageJson.name;
      }
    } catch {
      // Ignore error if package.json doesn't exist or is invalid
    }

    const now = new Date();
    const offset = now.getTimezoneOffset() * 60_000;
    const localIsoTime = new Date(now.getTime() - offset).toISOString().slice(0, -1);

    return {
      projectName,
      timestamp: localIsoTime,
      aspects: results,
      overallScore,
      isPrMode: context.isPrMode,
    };
  }

  private computeWeightedScore(
    results: ReadonlyArray<AspectResult>,
    context: AuditContext,
  ): number {
    if (results.length === 0) {
      return 0;
    }

    const configWeights = context.config.weights;
    const aspectWeights = context.config.aspectWeights;

    let totalWeightedScore = 0;
    let totalWeight = 0;

    for (const result of results) {
      const weight = this.getEffectiveWeight(result.aspectId, configWeights, aspectWeights);
      totalWeightedScore += result.score * weight;
      totalWeight += weight;
    }

    return totalWeight > 0 ? Math.round(totalWeightedScore / totalWeight) : 0;
  }

  private getEffectiveWeight(
    aspectId: AspectId,
    configWeights: AuditContext['config']['weights'],
    aspectWeights: AuditContext['config']['aspectWeights'],
  ): number {
    const aspectWeight = aspectWeights?.[aspectId];
    if (aspectWeight !== undefined) {
      return aspectWeight;
    }

    const category = this.aspectCategories.get(aspectId);
    if (category !== undefined) {
      const configCategoryWeight = configWeights?.[category];
      if (configCategoryWeight !== undefined) {
        return configCategoryWeight;
      }
      return defaultCategoryWeights[category];
    }

    return 1;
  }
}
