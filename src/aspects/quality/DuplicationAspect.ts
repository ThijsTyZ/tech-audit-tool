import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { bundledToolInvocation } from '../../utils/toolBinaries';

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

/** Extensions of the sources jscpd checks, and the jscpd formats they belong to. */
const sourceFilePattern = /\.(?:[cm]?[jt]sx?)$/u;
const jscpdFormats = 'typescript,javascript,tsx,jsx';
const ignoredPatterns = '**/node_modules/**,**/dist/**,**/coverage/**,**/*.test.*,**/*.spec.*';

/**
 * The paths jscpd scans: the top-level directories that hold sources, plus sources at the
 * project root. Derived from `context.files`, so any layout (`src/`, `app/`, `lib/`,
 * `packages/*`) is scanned. A directory can also hold files the audit excludes; jscpd skips
 * gitignored ones itself, and {@link countedSourceFiles} drops clones in the others.
 */
export function selectScanPaths(files: ReadonlyArray<string>): ReadonlyArray<string> {
  const scanPaths = new Set<string>();
  for (const file of files) {
    if (!sourceFilePattern.test(file)) continue;
    const [topLevel = file] = file.split(/[/\\]/u);
    scanPaths.add(topLevel);
  }
  return [...scanPaths].toSorted((a, b) => a.localeCompare(b));
}

/**
 * The audited sources a clone may be reported in: `context.files` (which honours `.gitignore`
 * and the configured exclusions) narrowed to the sources jscpd checks, without tests.
 */
export function countedSourceFiles(files: ReadonlyArray<string>): ReadonlySet<string> {
  return new Set(
    files
      .filter((file) => sourceFilePattern.test(file) && !/\.(?:test|spec)\./u.test(file))
      .map((file) => file.replaceAll('\\', '/')),
  );
}

/** A file name from the jscpd report as a project-relative path with forward slashes. */
function toProjectPath(projectRoot: string, fileName: string): string {
  const relativePath = path.isAbsolute(fileName) ? path.relative(projectRoot, fileName) : fileName;
  return relativePath.replaceAll('\\', '/').replace(/^\.\//u, '');
}

export class DuplicationAspect implements AuditAspect {
  public readonly id = 'duplication' as AspectId;
  public readonly name = 'Code Duplication Check';

  public async run(context: AuditContext): Promise<AspectResult> {
    const scanPaths = selectScanPaths(context.files);
    if (scanPaths.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No JavaScript or TypeScript sources to check for duplication.',
        details: 'The project has no .js/.jsx/.ts/.tsx sources.',
        issues: [],
      };
    }

    try {
      const output = await this.runJscpd(context, scanPaths);
      const countedFiles = countedSourceFiles(context.files);
      // A scanned directory can hold files the audit excludes; their clones do not count.
      const detectedClones = (output.duplicates ?? [])
        .map((clone) => ({
          ...clone,
          firstFile: {
            ...clone.firstFile,
            name: toProjectPath(context.projectRoot, clone.firstFile.name),
          },
          secondFile: {
            ...clone.secondFile,
            name: toProjectPath(context.projectRoot, clone.secondFile.name),
          },
        }))
        .filter(
          (clone) =>
            countedFiles.has(clone.firstFile.name) && countedFiles.has(clone.secondFile.name),
        );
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

  // eslint-disable-next-line class-methods-use-this -- groups with run() for cohesion
  private async runJscpd(
    context: AuditContext,
    scanPaths: ReadonlyArray<string>,
  ): Promise<JscpdJsonOutput> {
    // A fresh OS temp directory per run: nothing is written into the audited project, and
    // concurrent runs do not share a report file.
    const outputDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'tech-audit-jscpd-'));
    const reportFile = path.join(outputDirectory, 'jscpd-report.json');
    try {
      const { command, commandArguments } = bundledToolInvocation('jscpd', 'jscpd', [
        ...scanPaths,
        '--ignore',
        ignoredPatterns,
        '--gitignore',
        '--min-lines',
        '20',
        '--reporters',
        'json',
        '--output',
        outputDirectory,
        '--silent',
        '--format',
        jscpdFormats,
      ]);
      // jscpd exits with a non-zero code when it finds duplicates; the report file tells.
      const result = await context.runCommand(command, commandArguments);
      if (result.failure !== undefined) {
        throw new Error(`Could not run jscpd: ${result.failure}`);
      }

      try {
        // eslint-disable-next-line unicorn/prefer-json-parse-buffer
        const fileContent = await fs.readFile(reportFile, 'utf8');
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        const output: JscpdJsonOutput = JSON.parse(fileContent);
        return output;
      } catch (error) {
        throw new Error(
          `Failed to read/parse jscpd report from ${reportFile}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    } finally {
      await fs.rm(outputDirectory, { recursive: true, force: true });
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
      issues.push({
        severity: 'medium',
        message: `Found ${clone.lines} lines of duplicated code.`,
        filePath: clone.firstFile.name,
        details: `Clone found in:\n1. ${clone.firstFile.name}:${clone.firstFile.startLoc.line}-${clone.firstFile.endLoc.line}\n2. ${clone.secondFile.name}:${clone.secondFile.startLoc.line}-${clone.secondFile.endLoc.line}`,
        recommendation:
          'Refactor the duplicated code into a shared function or component to reduce maintenance burden and improve consistency.',
      });
    }

    return {
      issues,
      score: Math.max(0, 100 - issues.length * 2),
      summary: `Found ${issues.length} duplicated blocks.`,
    };
  }
}
