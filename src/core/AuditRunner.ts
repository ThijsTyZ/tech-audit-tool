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
}
