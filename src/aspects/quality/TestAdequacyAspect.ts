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

function extractAddedDeclarations(diff: string): ReadonlyArray<string> {
  const names: Array<string> = [];
  const lines = diff.split('\n');

  for (const line of lines) {
    if (!line.startsWith('+') || line.startsWith('+++')) continue;

    const addedLine = line.slice(1);
    names.push(
      ...extractNamesFromLine(addedLine, functionPattern),
      ...extractNamesFromLine(addedLine, arrowFunctionPattern),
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
        const hasTestFileInPr = this.hasCorrespondingTestFile(file, testFiles);

        // If no test file was changed for this source file, all new declarations are untested
        if (!hasTestFileInPr) {
          for (const name of addedDeclarations) {
            untestedDeclarations.push({ name, file });
          }
          continue;
        }

        // If a test file exists, check if the new declarations are referenced
        const testFilePath = this.findCorrespondingTestFile(file, testFiles);
        if (testFilePath) {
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

  private hasCorrespondingTestFile(sourceFile: string, testFiles: ReadonlyArray<string>): boolean {
    return this.findCorrespondingTestFile(sourceFile, testFiles) !== undefined;
  }

  private findCorrespondingTestFile(
    sourceFile: string,
    testFiles: ReadonlyArray<string>,
  ): string | undefined {
    // Match by filename and location:
    // - Same directory: src/foo.ts -> src/foo.test.ts or src/foo.spec.ts
    // - __tests__ directory: src/foo.ts -> src/__tests__/foo.test.ts or foo.spec.ts
    const normalizedSourceFile = sourceFile.replace(/\\/g, '/');
    const lastSlashIndex = normalizedSourceFile.lastIndexOf('/');
    const sourceDirectory =
      lastSlashIndex === -1 ? '' : normalizedSourceFile.slice(0, lastSlashIndex);
    const sourceFileName =
      lastSlashIndex === -1
        ? normalizedSourceFile
        : normalizedSourceFile.slice(lastSlashIndex + 1);
    const sourceBaseName = sourceFileName.replace(/\.(ts|tsx|js|jsx)$/, '');

    for (const testFile of testFiles) {
      const normalizedTestFile = testFile.replace(/\\/g, '/');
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
