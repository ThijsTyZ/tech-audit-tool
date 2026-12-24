import {
  type AspectCacheInput,
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

export class CircularDependencyAspect implements AuditAspect {
  public readonly id = 'circular-dependency' as AspectId;
  /** Path aliases come from the tsconfig chain, which may extend a config outside the project. */
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['compiler-config'];
  public readonly name = 'Circular Dependency Check';

  public async run(context: AuditContext): Promise<AspectResult> {
    let circularDependencies: ReadonlyArray<ReadonlyArray<string>>;

    try {
      const graph = await context.getProjectGraph();
      circularDependencies = graph.circularDependencies;
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Error running circular dependency check.',
        details: error instanceof Error ? error.message : String(error),
        issues: [
          {
            severity: 'critical',
            message: 'Failed to execute circular dependency check.',
            details: String(error),
          },
        ],
      };
    }

    const issues: Array<AuditIssue> = [];
    let summary: string;
    let score = 100;

    if (circularDependencies.length > 0) {
      summary = `Found ${circularDependencies.length.toString()} circular dependencies.`;
      score = Math.max(0, 100 - circularDependencies.length * 10); // Deduct 10 points per cycle

      for (const cycle of circularDependencies) {
        const cyclePath = cycle.join(' -> ');
        issues.push({
          severity: 'high',
          message: `Circular dependency detected: ${cyclePath}`,
          filePath: cycle[0] ?? 'unknown', // Blame the first file in the cycle
          recommendation:
            'Refactor code to break the circular dependency. Common solutions include moving shared logic to a separate file ("code splitting") or using dependency injection.',
          details: `Cycle: ${cycle.join('\n -> ')}`,
        });
      }
    } else {
      summary = 'No circular dependencies found.';
    }

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      issues,
      details:
        circularDependencies.length > 0
          ? `Found ${circularDependencies.length.toString()} cycles.\nSee issues for details.`
          : 'Dependencies are acyclic.',
    };
  }
}
