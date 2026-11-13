import fs from 'node:fs/promises';
import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

interface JscpdJsonLocation {
  line: number;
  column: number;
}

interface JscpdJsonFileBlock {
  name: string;
  startLoc: JscpdJsonLocation;
  endLoc: JscpdJsonLocation;
}

interface JscpdJsonClone {
  firstFile: JscpdJsonFileBlock;
  secondFile: JscpdJsonFileBlock;
  format: string;
  fragment: string;
  lines: number;
}

interface JscpdJsonOutput {
  duplicates?: Array<JscpdJsonClone>;
  statistics: {
    duplications: number;
    total: {
      lines: number;
      sources: number;
      size: number;
    };
  };
}

export class DuplicationAspect implements AuditAspect {
  public readonly id = 'duplication' as AspectId;
  public readonly name = 'Code Duplication Check';

  public async run(context: AuditContext): Promise<AspectResult> {
    try {
      const output = await this.runJscpd(context);
      const detectedClones = output.duplicates ?? [];
      const { issues, score, summary } = this.processClones(detectedClones);

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary,
        issues,
        details:
          issues.length > 0
            ? `Found ${issues.length} code clones.`
            : 'No code duplication detected.',
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Error running duplication check.',
        details: error instanceof Error ? error.message : String(error),
        issues: [
          {
            severity: 'critical',
            message: 'Failed to execute duplication check.',
            details: String(error),
          },
        ],
      };
    }
  }

  private async runJscpd(context: AuditContext): Promise<JscpdJsonOutput> {
    const outputDirectory = path.join(context.projectRoot, '.jscpd-output');
    const reportFile = path.join(outputDirectory, 'jscpd-report.json');
    // jscpd exits with a non-zero code when it finds duplicates; the report file tells.
    const result = await context.runCommand('npx', [
      'jscpd',
      'src',
      '--ignore',
      '**/node_modules/**,**/dist/**,**/coverage/**,**/*.test.ts,**/*.spec.ts',
      '--min-lines',
      '20',
      '--reporters',
      'json',
      '--output',
      outputDirectory,
      '--silent',
      '--format',
      'typescript,javascript',
    ]);
    if (result.failure !== undefined) {
      throw new Error(`Could not run jscpd: ${result.failure}`);
    }

    try {
      // eslint-disable-next-line unicorn/prefer-json-parse-buffer
      const fileContent = await fs.readFile(reportFile, 'utf8');
      // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
      const output: JscpdJsonOutput = JSON.parse(fileContent);
      await fs.rm(outputDirectory, { recursive: true, force: true });
      return output;
    } catch (error) {
      try {
        await fs.rm(outputDirectory, { recursive: true, force: true });
      } catch {
        // Ignore cleanup errors
      }
      throw new Error(
        `Failed to read/parse jscpd report from ${reportFile}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private processClones(detectedClones: ReadonlyArray<JscpdJsonClone>): {
    readonly issues: ReadonlyArray<AuditIssue>;
    readonly score: number;
    readonly summary: string;
  } {
    if (detectedClones.length === 0) {
      return { issues: [], score: 100, summary: 'No significant code duplication found.' };
    }

    const issues: Array<AuditIssue> = [];
    for (const clone of detectedClones) {
      if (clone.firstFile.name.includes('node_modules')) continue;
      issues.push({
        severity: 'medium',
        message: `Found ${clone.lines} lines of duplicated code.`,
        filePath: clone.firstFile.name,
        details: `Clone found in:\n1. ${clone.firstFile.name}:${clone.firstFile.startLoc.line}-${clone.firstFile.endLoc.line}\n2. ${clone.secondFile.name}:${clone.secondFile.startLoc.line}-${clone.secondFile.endLoc.line}`,
        recommendation:
          'Refactor the duplicated code into a shared function or component to reduce maintenance burden and improve consistency.',
      });
    }

    if (issues.length === 0) {
      return {
        issues: [],
        score: 100,
        summary: 'No significant code duplication found (filtered).',
      };
    }

    return {
      issues,
      score: Math.max(0, 100 - issues.length * 2),
      summary: `Found ${issues.length} duplicated blocks.`,
    };
  }
}
