import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

const functionPattern = /function\s+(\w+)/g;
const arrowFunctionPattern = /(?:const|let|var)\s+(\w+)\s*=\s*\(/g;
const classPattern = /class\s+(\w+)/g;

function isTestFile(filePath: string): boolean {
  return (
    filePath.includes('.test.') || filePath.includes('.spec.') || filePath.includes('__tests__/')
  );
}

function extractNamesFromLine(line: string, pattern: RegExp): ReadonlyArray<string> {
  const names: Array<string> = [];
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(line)) !== null) {
    if (match[1]) {
      names.push(match[1]);
    }
  }
  return names;
}

function extractArrowFunctionNames(line: string): ReadonlyArray<string> {
  if (!line.includes('=>')) return [];
  const names: Array<string> = [];
  arrowFunctionPattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = arrowFunctionPattern.exec(line)) !== null) {
    if (match[1]) {
      names.push(match[1]);
    }
  }
  return names;
}

function extractAddedDeclarations(diff: string): ReadonlyArray<string> {
  const names: Array<string> = [];
  const lines = diff.split('\n');

  for (const line of lines) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;

    const addedLine = line.slice(1);
    names.push(
      ...extractNamesFromLine(addedLine, functionPattern),
      ...extractArrowFunctionNames(addedLine),
      ...extractNamesFromLine(addedLine, classPattern),
    );
  }

  return names;
}

export class TestAdequacyAspect implements AuditAspect {
  public readonly id = 'test-adequacy' as AspectId;
  public readonly name = 'Test Adequacy (PR)';

  public async run(context: AuditContext): Promise<AspectResult> {
    // This aspect is only meaningful in PR mode
    if (!context.isPrMode) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'Test adequacy check is only applicable in PR mode.',
        details: 'Skipped — not in PR mode.',
        issues: [],
      };
    }

    const changedFiles = await context.getChangedFiles();
    const sourceFiles = changedFiles.filter(
      (file) =>
        !isTestFile(file) &&
        !file.includes('node_modules') &&
        (file.endsWith('.ts') ||
          file.endsWith('.tsx') ||
          file.endsWith('.js') ||
          file.endsWith('.jsx')),
    );
    const testFiles = changedFiles.filter((file) => isTestFile(file));

    const issues: Array<AuditIssue> = [];
    const untestedDeclarations: Array<{ readonly name: string; readonly file: string }> = [];
    let totalNewDeclarations = 0;

    for (const file of sourceFiles) {
      try {
        const diff = await context.getDiff(file);
        const addedDeclarations = extractAddedDeclarations(diff);

        if (addedDeclarations.length === 0) continue;

        totalNewDeclarations += addedDeclarations.length;

        // Check if corresponding test file exists in the PR changes
        const testFilePath = this.findCorrespondingTestFile(file, testFiles);

        // If no test file was changed for this source file, all new declarations are untested
        if (!testFilePath) {
          for (const name of addedDeclarations) {
            untestedDeclarations.push({ name, file });
          }
          continue;
        }

        // If a test file exists, check if the new declarations are referenced
        try {
          const testDiff = await context.getDiff(testFilePath);
          for (const name of addedDeclarations) {
            if (!testDiff.includes(name)) {
              untestedDeclarations.push({ name, file });
            }
          }
        } catch {
          // If we can't read the test diff, assume untested
          for (const name of addedDeclarations) {
            untestedDeclarations.push({ name, file });
          }
        }
      } catch {
        // Ignore diff read errors
      }
    }

    // Build issues from untested declarations
    for (const { name, file } of untestedDeclarations) {
      issues.push({
        severity: 'medium',
        message: `New declaration "${name}" appears to have no test coverage in this PR.`,
        filePath: file,
        recommendation: `Add tests for "${name}" to ensure it works as expected and to prevent regressions.`,
      });
    }

    // Calculate score
    const testedCount = totalNewDeclarations - untestedDeclarations.length;
    const testRatio = totalNewDeclarations > 0 ? testedCount / totalNewDeclarations : 1;
    const score = Math.round(Math.max(0, testRatio * 100));

    const summary = this.buildSummary(totalNewDeclarations, untestedDeclarations.length, testFiles);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary,
      details: `Analyzed ${sourceFiles.length.toString()} changed source files and ${testFiles.length.toString()} changed test files. Found ${totalNewDeclarations.toString()} new declarations, ${untestedDeclarations.length.toString()} appear untested.`,
      issues,
    };
  }

  private findCorrespondingTestFile(
    sourceFile: string,
    testFiles: ReadonlyArray<string>,
  ): string | undefined {
    const sourceBaseName = path.basename(sourceFile).replace(/\.(ts|tsx|js|jsx)$/, '');
    return testFiles.find((testFile) => {
      const testBaseName = path.basename(testFile);
      return (
        testBaseName.startsWith(`${sourceBaseName}.test.`) ||
        testBaseName.startsWith(`${sourceBaseName}.spec.`)
      );
    });
  }

  private buildSummary(
    totalDeclarations: number,
    untestedCount: number,
    testFiles: ReadonlyArray<string>,
  ): string {
    if (totalDeclarations === 0) {
      return 'No new function or class declarations found in this PR.';
    }

    if (untestedCount === 0) {
      return `All ${totalDeclarations.toString()} new declarations have corresponding test coverage.`;
    }

    const testFileNote = testFiles.length === 0 ? ' No test files were modified in this PR.' : '';

    return `${untestedCount.toString()} of ${totalDeclarations.toString()} new declarations appear to lack test coverage.${testFileNote}`;
  }
}
