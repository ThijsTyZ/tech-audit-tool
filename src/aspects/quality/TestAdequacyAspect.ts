import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';

const functionPattern = /function\s+(\w+)/g;
const arrowAssignmentPattern = /(?:const|let|var)\s+(\w+)\s*=\s*\(/g;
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

function extractAddedDeclarations(diff: string): ReadonlyArray<string> {
  const names: Array<string> = [];
  const lines = diff.split('\n');

  for (const [index, line] of lines.entries()) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;

    const addedLine = line.slice(1);
    names.push(
      ...extractNamesFromLine(addedLine, functionPattern),
      ...extractNamesFromLine(addedLine, classPattern),
    );

    // Arrow function: match assignment-with-paren and lookahead for arrow
    arrowAssignmentPattern.lastIndex = 0;
    const arrowMatch = arrowAssignmentPattern.exec(addedLine);
    if (arrowMatch?.[1]) {
      const lookahead = lines.slice(index, index + 6).join('\n');
      if (lookahead.includes('=>')) {
        names.push(arrowMatch[1]);
      }
    }
  }

  return names;
}

export class TestAdequacyAspect implements AuditAspect {
  public readonly id = 'test-adequacy' as AspectId;
  public readonly name = 'Test Adequacy (PR)';

  public async run(context: AuditContext): Promise<AspectResult> {
    // This aspect is only meaningful in PR mode
    if (!context.isPullRequestMode) {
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

    const { untestedDeclarations, totalNewDeclarations } = await this.analyzeDeclarationsForTests(
      context,
      sourceFiles,
      testFiles,
    );

    const issues: Array<AuditIssue> = untestedDeclarations.map(({ name, file }) => ({
      severity: 'medium' as const,
      message: `New declaration "${name}" appears to have no test coverage in this PR.`,
      filePath: file,
      recommendation: `Add tests for "${name}" to ensure it works as expected and to prevent regressions.`,
    }));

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

  private markAllUntested(
    declarations: ReadonlyArray<string>,
    file: string,
    target: Array<{ readonly name: string; readonly file: string }>,
  ): void {
    for (const name of declarations) {
      target.push({ name, file });
    }
  }

  private async processSourceFileDeclarations(
    context: AuditContext,
    file: string,
    testFiles: ReadonlyArray<string>,
    untestedDeclarations: Array<{ readonly name: string; readonly file: string }>,
  ): Promise<number> {
    const diff = await context.getDiff(file);
    const addedDeclarations = extractAddedDeclarations(diff);
    if (addedDeclarations.length === 0) return 0;

    const testFilePath = this.findCorrespondingTestFile(file, testFiles);
    if (!testFilePath) {
      this.markAllUntested(addedDeclarations, file, untestedDeclarations);
      return addedDeclarations.length;
    }

    try {
      const testDiff = await context.getDiff(testFilePath);
      for (const name of addedDeclarations) {
        if (!testDiff.includes(name)) {
          untestedDeclarations.push({ name, file });
        }
      }
    } catch {
      this.markAllUntested(addedDeclarations, file, untestedDeclarations);
    }

    return addedDeclarations.length;
  }

  private async analyzeDeclarationsForTests(
    context: AuditContext,
    sourceFiles: ReadonlyArray<string>,
    testFiles: ReadonlyArray<string>,
  ): Promise<{
    readonly untestedDeclarations: ReadonlyArray<{ readonly name: string; readonly file: string }>;
    readonly totalNewDeclarations: number;
  }> {
    const untestedDeclarations: Array<{ readonly name: string; readonly file: string }> = [];
    let totalNewDeclarations = 0;

    for (const file of sourceFiles) {
      try {
        totalNewDeclarations += await this.processSourceFileDeclarations(
          context,
          file,
          testFiles,
          untestedDeclarations,
        );
      } catch {
        // Ignore diff read errors
      }
    }

    return { untestedDeclarations, totalNewDeclarations };
  }

  private findCorrespondingTestFile(
    sourceFile: string,
    testFiles: ReadonlyArray<string>,
  ): string | undefined {
    // Match by filename and location:
    // - Same directory: src/foo.ts -> src/foo.test.ts or src/foo.spec.ts
    // - __tests__ directory: src/foo.ts -> src/__tests__/foo.test.ts or foo.spec.ts
    const normalizedSourceFile = sourceFile.replaceAll('\\', '/');
    const lastSlashIndex = normalizedSourceFile.lastIndexOf('/');
    const sourceDirectory =
      lastSlashIndex === -1 ? '' : normalizedSourceFile.slice(0, lastSlashIndex);
    const sourceFileName =
      lastSlashIndex === -1 ? normalizedSourceFile : normalizedSourceFile.slice(lastSlashIndex + 1);
    const sourceBaseName = sourceFileName.replace(/\.(ts|tsx|js|jsx)$/, '');

    for (const testFile of testFiles) {
      const normalizedTestFile = testFile.replaceAll('\\', '/');
      const testLastSlashIndex = normalizedTestFile.lastIndexOf('/');
      const testDirectory =
        testLastSlashIndex === -1 ? '' : normalizedTestFile.slice(0, testLastSlashIndex);
      const testFileName =
        testLastSlashIndex === -1
          ? normalizedTestFile
          : normalizedTestFile.slice(testLastSlashIndex + 1);

      const match = /^(.+)\.(test|spec)\.(ts|tsx|js|jsx)$/.exec(testFileName);
      if (match === null) {
        continue;
      }

      const testBaseName = match[1];
      if (testBaseName !== sourceBaseName) {
        continue;
      }

      const isSameDirectory = testDirectory === sourceDirectory;
      const testsDirectorySuffix = '/__tests__';
      const isTestsSiblingDirectory =
        testDirectory.endsWith(testsDirectorySuffix) &&
        testDirectory.slice(0, testDirectory.length - testsDirectorySuffix.length) ===
          sourceDirectory;

      if (isSameDirectory || isTestsSiblingDirectory) {
        return testFile;
      }
    }

    return undefined;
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
