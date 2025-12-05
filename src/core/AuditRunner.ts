import { type AuditAspect, type AuditResult, type AspectResult, type AuditContext } from '../types';

export class AuditRunner {
  private readonly aspects: Array<AuditAspect> = [];

  public registerAspect(aspect: AuditAspect): void {
    this.aspects.push(aspect);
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

    const totalScore = results.reduce((accumulator, r) => accumulator + r.score, 0);
    const overallScore = this.aspects.length > 0 ? Math.round(totalScore / this.aspects.length) : 0;

    return {
      projectName: 'Unknown Project', // TODO: Get from package.json
      timestamp: new Date().toISOString(),
      aspects: results,
      overallScore,
    };
  }
}
