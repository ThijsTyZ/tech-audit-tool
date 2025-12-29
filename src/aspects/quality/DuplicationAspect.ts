import fs from 'fs/promises';
import path from 'path';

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

interface JscpdJsonClone {
  duplicationA: {
    sourceId: string;
    start: JscpdJsonLocation;
    end: JscpdJsonLocation;
  };
  duplicationB: {
    sourceId: string;
    start: JscpdJsonLocation;
    end: JscpdJsonLocation;
  };
  format: string;
  fragment: string;
}

interface JscpdJsonOutput {
  duplicates: Array<JscpdJsonClone>;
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
    const issues: Array<AuditIssue> = [];
    let summary = '';
    let score = 100;

    try {
      // Execute jscpd via CLI to avoid programmatic API issues with ignores
      // We scan 'src' directory explicitly and ignore node_modules
      // Using --reporters json to get parseable output
      const reportPath = path.join(context.projectRoot, 'jscpd-report.json');
      // Pass absolute path to --output to ensure we know where it is
      // Note: jscpd might append /jscpd-report.json to the output path if it's a directory,
      // but if we pass a file path?. CLI help says -o, --output <path> 'path to report file'

      const command = `npx jscpd src --ignore "**/node_modules/**,**/dist/**,**/coverage/**" --reporters json --output "${reportPath}" --silent --format "typescript,javascript"`;

      try {
        await context.execCommand(command);
      } catch (error: any) {
        // jscpd exits with non-zero if duplicates are found. We ignore error here and check file.
      }

      let output: JscpdJsonOutput;
      try {
        const fileContent = await fs.readFile(reportPath, 'utf-8');
        output = JSON.parse(fileContent);

        // Cleanup
        await fs.unlink(reportPath);
      } catch (e) {
        throw new Error(
          `Failed to read/parse jscpd report from ${reportPath}: ${e instanceof Error ? e.message : String(e)}`,
        );
      }

      const detectedClones = output.duplicates || [];

      if (detectedClones.length > 0) {
        summary = `Found ${detectedClones.length} duplicated blocks.`;
        score = Math.max(0, 100 - detectedClones.length * 2); // Deduct 2 points per duplication

        for (const clone of detectedClones) {
          // Check if file is inside node_modules (double check)
          if (clone.duplicationA.sourceId.includes('node_modules')) continue;

          const duplicationLines = clone.duplicationA.end.line - clone.duplicationA.start.line + 1;
          issues.push({
            severity: 'medium',
            message: `Found ${duplicationLines} lines of duplicated code.`,
            filePath: clone.duplicationA.sourceId,
            details: `Clone found in:\n1. ${clone.duplicationA.sourceId}:${clone.duplicationA.start.line}-${clone.duplicationA.end.line}\n2. ${clone.duplicationB.sourceId}:${clone.duplicationB.start.line}-${clone.duplicationB.end.line}`,
            recommendation:
              'Refactor the duplicated code into a shared function or component to reduce maintenance burden and improve consistency.',
          });
        }

        // Recalculate summary based on filtered issues if necessary
        if (issues.length !== detectedClones.length) {
          summary = `Found ${issues.length} relevant duplicated blocks.`;
          score = Math.max(0, 100 - issues.length * 2);
        }

        // If filtered issues is 0 but detectedClones > 0 (all were node_modules), update summary
        if (issues.length === 0 && detectedClones.length > 0) {
          summary = 'No significant code duplication found (filtered).';
          score = 100;
        }
      } else {
        summary = 'No significant code duplication found.';
      }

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
      // If usage info is printed (args error), it usually goes to stderr or stdout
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
}
