/**
 * Thrown by an aspect's `run` when a prerequisite in the audited project is missing (for example
 * the project's own TypeScript compiler is not installed), so the aspect cannot say anything
 * about the code. The runner lists the aspect under `AuditResult.skippedAspects` with `reason`,
 * instead of scoring it or counting it as failed.
 */
export class AspectSkippedError extends Error {
  public constructor(public readonly reason: string) {
    super(reason);
    this.name = 'AspectSkippedError';
  }
}
