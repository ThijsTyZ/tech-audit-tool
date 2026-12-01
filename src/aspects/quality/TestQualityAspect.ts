import path from 'node:path';
import {
  Node,
  SyntaxKind,
  VariableDeclarationKind,
  type CallExpression,
  type SourceFile,
} from 'ts-morph';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  disposeSourceFile,
  getNodeLine,
  getNodeLineText,
  parseSourceFile,
} from '../../utils/astParser';
import { createGitignoreFilter, toRelativePosixPath } from '../../utils/fileFilters';
import { extractChangedLineRangesByFile, type LineRange } from '../../utils/unifiedDiff';

const testFunctionNames = new Set(['it', 'test', 'xit', 'xtest', 'fit']);
const describeFunctionNames = new Set(['describe', 'xdescribe', 'fdescribe', 'suite']);
const assertionRootNames = new Set(['expect', 'assert', 'chai']);
const snapshotMatcherNames = new Set([
  'toMatchSnapshot',
  'toMatchInlineSnapshot',
  'toMatchFileSnapshot',
  'toThrowErrorMatchingSnapshot',
  'toThrowErrorMatchingInlineSnapshot',
]);
const timerFunctionNames = new Set(['setTimeout', 'setInterval']);
const networkRootNames = new Set(['fetch', 'axios']);
const networkConstructorNames = new Set(['XMLHttpRequest']);

const testFileExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mts', '.cts', '.mjs', '.cjs'];
const maximumInlineSnapshotLines = 30;
const maximumSnapshotFileEntryLines = 80;
const minimumChangedLinesForDensityCheck = 100;
const changedLinesPerExpectedAssertion = 50;

interface Finding {
  readonly issue: AuditIssue;
  readonly deduction: number;
  readonly startLine: number;
  readonly endLine: number;
}

interface FileAnalysis {
  readonly findings: ReadonlyArray<Finding>;
  readonly testCount: number;
  /** 1-based line of every assertion found, so PR mode can count only changed ones. */
  readonly assertionLines: ReadonlyArray<number>;
}

function isTestFilePath(filePath: string): boolean {
  const fileName = path.basename(filePath).toLowerCase();
  if (!testFileExtensions.some((extension) => fileName.endsWith(extension))) return false;
  return fileName.includes('.test.') || fileName.includes('.spec.');
}

function isSnapshotFilePath(filePath: string): boolean {
  return filePath.endsWith('.snap');
}

/**
 * Returns the leftmost identifier of a call's callee, so `it.skip(...)` and
 * `it.each([])(...)` both resolve to `it`.
 */
function getCalleeRootName(call: CallExpression): string {
  let expression: Node = call.getExpression();
  while (
    Node.isPropertyAccessExpression(expression) ||
    Node.isElementAccessExpression(expression) ||
    Node.isCallExpression(expression)
  ) {
    expression = expression.getExpression();
  }
  return expression.getText();
}

/** Returns the property names in a call's callee chain, e.g. `['skip']` for `it.skip(...)`. */
function getCalleeMemberNames(call: CallExpression): ReadonlyArray<string> {
  const names: Array<string> = [];
  let expression: Node = call.getExpression();
  while (
    Node.isPropertyAccessExpression(expression) ||
    Node.isElementAccessExpression(expression) ||
    Node.isCallExpression(expression)
  ) {
    if (Node.isPropertyAccessExpression(expression)) {
      names.push(expression.getName());
    }
    expression = expression.getExpression();
  }
  return names;
}

function isTestCall(call: CallExpression): boolean {
  return testFunctionNames.has(getCalleeRootName(call));
}

function isSkippedCall(call: CallExpression): boolean {
  const rootName = getCalleeRootName(call);
  if (rootName === 'xit' || rootName === 'xtest' || rootName === 'xdescribe') return true;
  const memberNames = getCalleeMemberNames(call);
  return memberNames.includes('skip') || memberNames.includes('todo');
}

function isFocusedCall(call: CallExpression): boolean {
  const rootName = getCalleeRootName(call);
  if (rootName === 'fit' || rootName === 'fdescribe') return true;
  return getCalleeMemberNames(call).includes('only');
}

function getTestTitle(call: CallExpression): string {
  const firstArgument = call.getArguments()[0];
  if (firstArgument === undefined) return 'unnamed test';
  if (Node.isStringLiteral(firstArgument) || Node.isNoSubstitutionTemplateLiteral(firstArgument)) {
    return firstArgument.getLiteralText();
  }
  return firstArgument.getText().slice(0, 60);
}

function getTestBody(call: CallExpression): Node | undefined {
  const functionArgument = call
    .getArguments()
    .find((argument) => Node.isArrowFunction(argument) || Node.isFunctionExpression(argument));
  return functionArgument?.getLastChildByKind(SyntaxKind.Block) ?? functionArgument;
}

function isAssertionCall(call: CallExpression): boolean {
  if (assertionRootNames.has(getCalleeRootName(call))) return true;
  return getCalleeMemberNames(call).includes('should');
}

function isSnapshotCall(call: CallExpression): boolean {
  return getCalleeMemberNames(call).some((name) => snapshotMatcherNames.has(name));
}

function getAssertionCalls(body: Node): ReadonlyArray<CallExpression> {
  return body
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => isAssertionCall(call) || isSnapshotCall(call))
    .filter((call) => {
      // Only count the outermost call of an assertion chain, so an expect
      // followed by a matcher counts as one assertion rather than two.
      const parentCall = call.getFirstAncestorByKind(SyntaxKind.CallExpression);
      return parentCall === undefined || !isAssertionCall(parentCall);
    });
}

function isLiteralNode(node: Node): boolean {
  return (
    Node.isStringLiteral(node) ||
    Node.isNumericLiteral(node) ||
    Node.isNoSubstitutionTemplateLiteral(node) ||
    node.getKind() === SyntaxKind.TrueKeyword ||
    node.getKind() === SyntaxKind.FalseKeyword ||
    node.getKind() === SyntaxKind.NullKeyword
  );
}

/**
 * A trivial assertion has a literal on both sides — asserting a constant equals
 * itself — so it passes regardless of the behaviour under test.
 */
function isTrivialAssertion(call: CallExpression): boolean {
  const expectCall = call.getExpression().getFirstDescendantByKind(SyntaxKind.CallExpression);
  if (expectCall === undefined || getCalleeRootName(expectCall) !== 'expect') return false;

  const actualArgument = expectCall.getArguments()[0];
  if (actualArgument === undefined || !isLiteralNode(actualArgument)) return false;

  return call.getArguments().every((argument) => isLiteralNode(argument));
}

function createFinding(
  node: Node,
  severity: AuditIssue['severity'],
  message: string,
  recommendation: string,
  deduction: number,
): Finding {
  return {
    issue: {
      severity,
      message,
      line: getNodeLine(node),
      snippet: getNodeLineText(node).slice(0, 120),
      recommendation,
    },
    deduction,
    startLine: getNodeLine(node),
    endLine: node.getEndLineNumber(),
  };
}

function detectSkippedAndFocusedTests(sourceFile: SourceFile): ReadonlyArray<Finding> {
  const findings: Array<Finding> = [];

  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const rootName = getCalleeRootName(call);
    const isSuiteCall = describeFunctionNames.has(rootName);
    if (!isSuiteCall && !testFunctionNames.has(rootName)) continue;

    const label = isSuiteCall ? 'suite' : 'test';
    if (isSkippedCall(call)) {
      findings.push(
        createFinding(
          call,
          'medium',
          `Skipped ${label} "${getTestTitle(call)}" — it never runs`,
          'Re-enable the test or delete it; permanently skipped tests hide gaps in coverage.',
          5,
        ),
      );
      continue;
    }

    if (isFocusedCall(call)) {
      findings.push(
        createFinding(
          call,
          'high',
          `Focused ${label} "${getTestTitle(call)}" — all other tests in the file are silently skipped`,
          'Remove the .only / f-prefix before merging so the full suite runs in CI.',
          10,
        ),
      );
    }
  }

  return findings;
}

function detectOversizedInlineSnapshots(
  snapshotCalls: ReadonlyArray<CallExpression>,
  title: string,
): ReadonlyArray<Finding> {
  const findings: Array<Finding> = [];

  for (const snapshotCall of snapshotCalls) {
    const inlineArgument = snapshotCall.getArguments()[0];
    if (inlineArgument === undefined) continue;

    const lineCount = inlineArgument.getText().split('\n').length;
    if (lineCount <= maximumInlineSnapshotLines) continue;

    findings.push(
      createFinding(
        snapshotCall,
        'low',
        `Oversized inline snapshot in "${title}" (${lineCount.toString()} lines)`,
        `Keep inline snapshots under ${maximumInlineSnapshotLines.toString()} lines, or assert on the specific fields instead — large snapshots are rubber-stamped, not reviewed.`,
        2,
      ),
    );
  }

  return findings;
}

function analyzeTestAssertions(sourceFile: SourceFile): FileAnalysis {
  const findings: Array<Finding> = [];
  const assertionLines: Array<number> = [];
  let testCount = 0;

  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (!isTestCall(call)) continue;

    const body = getTestBody(call);
    if (body === undefined) continue;

    testCount += 1;

    const assertionCalls = getAssertionCalls(body);
    assertionLines.push(...assertionCalls.map((assertion) => getNodeLine(assertion)));

    if (isSkippedCall(call)) continue;

    const snapshotCalls = assertionCalls.filter((assertion) => isSnapshotCall(assertion));
    const title = getTestTitle(call);

    if (assertionCalls.length === 0) {
      findings.push(
        createFinding(
          call,
          'medium',
          `Test "${title}" contains no assertions`,
          'Assert on the observable behaviour, or remove the test — a test without assertions only checks that nothing throws.',
          5,
        ),
      );
      continue;
    }

    for (const trivialAssertion of assertionCalls.filter((assertion) =>
      isTrivialAssertion(assertion),
    )) {
      findings.push(
        createFinding(
          trivialAssertion,
          'medium',
          `Trivial assertion in "${title}" — ${trivialAssertion.getText().slice(0, 60)} compares literals`,
          'Assert on a value produced by the code under test instead of comparing two constants.',
          5,
        ),
      );
    }

    if (snapshotCalls.length === assertionCalls.length) {
      const firstSnapshotCall = snapshotCalls[0];
      if (firstSnapshotCall !== undefined) {
        findings.push(
          createFinding(
            firstSnapshotCall,
            'medium',
            `Test "${title}" asserts only via snapshots`,
            'Add focused assertions on the properties that matter; snapshot-only tests get re-recorded instead of reviewed.',
            5,
          ),
        );
      }
    }

    findings.push(...detectOversizedInlineSnapshots(snapshotCalls, title));
  }

  return { findings, testCount, assertionLines };
}

/**
 * Flakiness signals that appear as constructor calls rather than plain calls:
 * `new Date()` reading the real clock, and `new XMLHttpRequest()` reaching the
 * real network.
 */
function detectFlakyConstructions(
  sourceFile: SourceFile,
  hasFakeTimers: boolean,
  hasNetworkMock: boolean,
): ReadonlyArray<Finding> {
  const findings: Array<Finding> = [];

  for (const expression of sourceFile.getDescendantsOfKind(SyntaxKind.NewExpression)) {
    const constructorName = expression.getExpression().getText();

    if (!hasFakeTimers && constructorName === 'Date' && expression.getArguments().length === 0) {
      findings.push(
        createFinding(
          expression,
          'medium',
          'Test constructs new Date() from the real clock — results depend on when it runs',
          'Pass an explicit date, or freeze time with vi.useFakeTimers()/vi.setSystemTime().',
          5,
        ),
      );
      continue;
    }

    if (!hasNetworkMock && networkConstructorNames.has(constructorName)) {
      findings.push(
        createFinding(
          expression,
          'medium',
          `Test performs a real network call via ${constructorName} — it fails whenever the network or remote does`,
          'Mock the HTTP layer (vi.mock, MSW, nock) so the test stays hermetic.',
          5,
        ),
      );
    }
  }

  return findings;
}

/**
 * Assigning to a variable declared at module scope from inside a test makes the
 * suite order-dependent: the next test observes whatever the previous one left
 * behind. Setup hooks (`beforeEach`) are the correct place for this, so only
 * assignments inside test bodies are reported.
 */
function detectSharedStateMutations(sourceFile: SourceFile): ReadonlyArray<Finding> {
  const moduleScopedNames = new Set<string>();
  for (const statement of sourceFile.getVariableStatements()) {
    if (statement.getDeclarationKind() === VariableDeclarationKind.Const) continue;
    for (const declaration of statement.getDeclarations()) {
      moduleScopedNames.add(declaration.getName());
    }
  }
  if (moduleScopedNames.size === 0) return [];

  const findings: Array<Finding> = [];
  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (!isTestCall(call)) continue;

    const body = getTestBody(call);
    if (body === undefined) continue;

    for (const assignment of body.getDescendantsOfKind(SyntaxKind.BinaryExpression)) {
      if (assignment.getOperatorToken().getKind() !== SyntaxKind.EqualsToken) continue;

      const target = assignment.getLeft().getText();
      if (!moduleScopedNames.has(target)) continue;

      findings.push(
        createFinding(
          assignment,
          'low',
          `Test "${getTestTitle(call)}" mutates module-level "${target}" — the suite becomes order-dependent`,
          'Reset shared state in beforeEach, or keep the state local to the test.',
          2,
        ),
      );
    }
  }
  return findings;
}

function detectFlakinessSignals(sourceFile: SourceFile): ReadonlyArray<Finding> {
  const findings: Array<Finding> = [];
  const fullText = sourceFile.getFullText();
  const hasFakeTimers = fullText.includes('useFakeTimers') || fullText.includes('setSystemTime');
  const hasRandomStub = /['"]random['"]/.test(fullText);
  const hasNetworkMock =
    fullText.includes('vi.mock') ||
    fullText.includes('jest.mock') ||
    fullText.includes('msw') ||
    fullText.includes('nock') ||
    fullText.includes('mockFetch') ||
    fullText.includes('spyOn(globalThis');

  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const rootName = getCalleeRootName(call);
    const memberNames = getCalleeMemberNames(call);

    if (!hasFakeTimers && timerFunctionNames.has(rootName)) {
      findings.push(
        createFinding(
          call,
          'medium',
          `Test relies on a real ${rootName} — a timing-dependent test is flaky under CI load`,
          'Use fake timers (vi.useFakeTimers) or wait on a condition/promise instead of a fixed delay.',
          5,
        ),
      );
      continue;
    }

    if (!hasFakeTimers && rootName === 'Date' && memberNames.includes('now')) {
      findings.push(
        createFinding(
          call,
          'medium',
          'Test reads the real clock via Date.now() — results depend on when it runs',
          'Freeze time with vi.useFakeTimers()/vi.setSystemTime(), or inject the timestamp.',
          5,
        ),
      );
      continue;
    }

    if (!hasRandomStub && rootName === 'Math' && memberNames.includes('random')) {
      findings.push(
        createFinding(
          call,
          'medium',
          'Test uses Math.random() — non-deterministic input makes failures unreproducible',
          'Use fixed fixture values, or stub Math.random with a seeded value.',
          5,
        ),
      );
      continue;
    }

    if (!hasNetworkMock && networkRootNames.has(rootName)) {
      findings.push(
        createFinding(
          call,
          'medium',
          `Test performs a real network call via ${rootName} — it fails whenever the network or remote does`,
          'Mock the HTTP layer (vi.mock, MSW, nock) so the test stays hermetic.',
          5,
        ),
      );
    }
  }

  findings.push(
    ...detectFlakyConstructions(sourceFile, hasFakeTimers, hasNetworkMock),
    ...detectSharedStateMutations(sourceFile),
  );

  return findings;
}

/**
 * Restricts findings to nodes overlapping the PR's changed line ranges: in PR
 * mode the full (current) file is parsed for accurate AST analysis, but only
 * what the PR touched should be reported.
 */
function isLineInChangedRanges(line: number, changedRanges: ReadonlyArray<LineRange>): boolean {
  return changedRanges.some((range) => line >= range.start && line <= range.end);
}

function filterFindingsToChangedLines(
  findings: ReadonlyArray<Finding>,
  changedRanges: ReadonlyArray<LineRange> | undefined,
): ReadonlyArray<Finding> {
  if (changedRanges === undefined) return [];
  return findings.filter((finding) =>
    changedRanges.some((range) => finding.startLine <= range.end && finding.endLine >= range.start),
  );
}

export class TestQualityAspect implements AuditAspect {
  public readonly id = 'test-quality' as AspectId;
  public readonly name = 'Test Quality';
  public readonly canBeSampled = true;

  public async run(context: AuditContext): Promise<AspectResult> {
    const gitignoreFilter = await createGitignoreFilter(context);
    const candidateFiles = context.isPullRequestMode
      ? await context.getChangedFiles()
      : context.files;
    const inspectedFiles = candidateFiles.filter(
      (file) => !gitignoreFilter.ignores(toRelativePosixPath(file, context.projectRoot)),
    );
    const testFiles = inspectedFiles.filter((file) => isTestFilePath(file));
    const snapshotFiles = inspectedFiles.filter((file) => isSnapshotFilePath(file));

    if (testFiles.length === 0 && snapshotFiles.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: context.isPullRequestMode
          ? 'No test files were changed in this PR.'
          : 'No test files found to analyze.',
        details: 'Skipped — no test or snapshot files in scope.',
        issues: [],
      };
    }

    const changedRangesByFile = context.isPullRequestMode
      ? await this.getChangedRangesByFile(context)
      : undefined;

    const issues: Array<AuditIssue> = [];
    let totalDeduction = 0;
    let totalTestCount = 0;
    let totalAssertionCount = 0;

    for (const file of testFiles) {
      const relativePath = toRelativePosixPath(file, context.projectRoot);
      const changedRanges = changedRangesByFile?.get(
        path.resolve(context.projectRoot, relativePath),
      );
      const analysis = await this.analyzeTestFile(context, file, relativePath);
      totalTestCount += analysis.testCount;
      totalAssertionCount +=
        changedRangesByFile === undefined
          ? analysis.assertionLines.length
          : analysis.assertionLines.filter((line) =>
              isLineInChangedRanges(line, changedRanges ?? []),
            ).length;

      const findings =
        changedRangesByFile === undefined
          ? analysis.findings
          : filterFindingsToChangedLines(analysis.findings, changedRanges);

      for (const finding of findings) {
        issues.push({ ...finding.issue, filePath: relativePath });
        totalDeduction += finding.deduction;
      }
    }

    for (const file of snapshotFiles) {
      const relativePath = toRelativePosixPath(file, context.projectRoot);
      const snapshotFindings = await this.analyzeSnapshotFile(context, file);
      const findings =
        changedRangesByFile === undefined
          ? snapshotFindings
          : filterFindingsToChangedLines(
              snapshotFindings,
              changedRangesByFile.get(path.resolve(context.projectRoot, relativePath)),
            );

      for (const finding of findings) {
        issues.push({ ...finding.issue, filePath: relativePath });
        totalDeduction += finding.deduction;
      }
    }

    const densityFinding = this.checkAssertionDensity(
      context,
      changedRangesByFile,
      totalAssertionCount,
    );
    if (densityFinding !== undefined) {
      issues.push(densityFinding.issue);
      totalDeduction += densityFinding.deduction;
    }

    const score = this.calculateScore(totalDeduction, testFiles.length);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} test-quality issue(s) across ${testFiles.length.toString()} test file(s).`
          : `No test-quality issues found in ${testFiles.length.toString()} test file(s).`,
      details: `Analyzed ${testFiles.length.toString()} test file(s) and ${snapshotFiles.length.toString()} snapshot file(s): ${totalTestCount.toString()} test(s) with ${totalAssertionCount.toString()} assertion(s)${context.isPullRequestMode ? ' on changed lines' : ''}. Checks: skipped/focused tests, missing and trivial assertions, snapshot-only tests, oversized snapshots, and flakiness signals (real timers, real clock, randomness, real network, shared mutable state).`,
      issues,
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async analyzeTestFile(
    context: AuditContext,
    file: string,
    relativePath: string,
  ): Promise<FileAnalysis> {
    let content: string;
    try {
      content = await context.readFile(file);
    } catch {
      return { findings: [], testCount: 0, assertionLines: [] };
    }

    const sourceFile = parseSourceFile(relativePath, content);
    if (!sourceFile) return { findings: [], testCount: 0, assertionLines: [] };

    try {
      const assertionAnalysis = analyzeTestAssertions(sourceFile);
      return {
        findings: [
          ...detectSkippedAndFocusedTests(sourceFile),
          ...assertionAnalysis.findings,
          ...detectFlakinessSignals(sourceFile),
        ],
        testCount: assertionAnalysis.testCount,
        assertionLines: assertionAnalysis.assertionLines,
      };
    } catch {
      return { findings: [], testCount: 0, assertionLines: [] };
    } finally {
      disposeSourceFile(sourceFile);
    }
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async analyzeSnapshotFile(
    context: AuditContext,
    file: string,
  ): Promise<ReadonlyArray<Finding>> {
    let content: string;
    try {
      content = await context.readFile(file);
    } catch {
      return [];
    }

    const findings: Array<Finding> = [];
    const lines = content.split('\n');
    let entryName: string | undefined;
    let entryStartLine = 0;

    for (const [index, line] of lines.entries()) {
      const entryMatch = /^exports\[`(?<name>.*)`]\s*=/.exec(line);
      if (entryMatch?.groups?.['name'] !== undefined) {
        entryName = entryMatch.groups['name'];
        entryStartLine = index + 1;
        continue;
      }

      if (entryName === undefined || line.trimEnd() !== '`;') continue;

      const entryLineCount = index + 1 - entryStartLine;
      if (entryLineCount > maximumSnapshotFileEntryLines) {
        findings.push({
          issue: {
            severity: 'low',
            message: `Oversized snapshot "${entryName}" (${entryLineCount.toString()} lines)`,
            line: entryStartLine,
            recommendation: `Split the snapshot or assert on specific fields instead — snapshots over ${maximumSnapshotFileEntryLines.toString()} lines are re-recorded rather than reviewed.`,
          },
          deduction: 2,
          startLine: entryStartLine,
          endLine: index + 1,
        });
      }
      entryName = undefined;
    }

    return findings;
  }

  /**
   * In PR mode, compares the assertions on the PR's changed test lines against
   * the amount of changed production code — a large change backed by a handful
   * of assertions is thinly tested even when every touched file has some test.
   */
  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private checkAssertionDensity(
    context: AuditContext,
    changedRangesByFile: ReadonlyMap<string, ReadonlyArray<LineRange>> | undefined,
    assertionCount: number,
  ): Finding | undefined {
    if (!context.isPullRequestMode || changedRangesByFile === undefined) return undefined;

    let changedSourceLines = 0;
    for (const [absolutePath, ranges] of changedRangesByFile) {
      if (isTestFilePath(absolutePath) || isSnapshotFilePath(absolutePath)) continue;
      for (const range of ranges) {
        changedSourceLines += range.end - range.start + 1;
      }
    }

    if (changedSourceLines < minimumChangedLinesForDensityCheck) return undefined;

    const expectedAssertions = Math.floor(changedSourceLines / changedLinesPerExpectedAssertion);
    if (assertionCount >= expectedAssertions) return undefined;

    return {
      issue: {
        severity: 'medium',
        message: `Low assertion density: ${assertionCount.toString()} assertion(s) for ${changedSourceLines.toString()} changed source line(s) (expected at least ${expectedAssertions.toString()})`,
        recommendation:
          'Add assertions covering the behaviour this PR changes; assertion count is a better signal of test strength than test count.',
      },
      deduction: 10,
      startLine: 0,
      endLine: 0,
    };
  }

  /**
   * Density-based scoring: the same number of findings weighs heavier in a suite
   * of a few test files than across a large, well-tested suite.
   */
  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private calculateScore(totalDeduction: number, testFileCount: number): number {
    if (totalDeduction === 0) return 100;
    const normalizedFileCount = Math.max(1, testFileCount);
    const penalty = Math.min(totalDeduction, totalDeduction / (normalizedFileCount / 5));
    return Math.max(0, Math.round(100 - penalty));
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async getChangedRangesByFile(
    context: AuditContext,
  ): Promise<ReadonlyMap<string, ReadonlyArray<LineRange>>> {
    try {
      const diff = await context.getDiff();
      // Diff paths are relative to the git root (the monorepo root when auditing
      // a workspace), while issue paths are relative to the project root —
      // normalize both to absolute paths so they can be compared.
      const gitRoot = context.monorepoRoot ?? context.projectRoot;
      const rangesByAbsolutePath = new Map<string, ReadonlyArray<LineRange>>();
      for (const [filePath, ranges] of extractChangedLineRangesByFile(diff)) {
        rangesByAbsolutePath.set(path.resolve(gitRoot, filePath), ranges);
      }
      return rangesByAbsolutePath;
    } catch {
      return new Map();
    }
  }
}
