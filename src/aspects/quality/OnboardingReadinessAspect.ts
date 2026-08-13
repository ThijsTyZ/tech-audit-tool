import { Node, SyntaxKind, type MethodDeclaration, type VariableDeclaration } from 'ts-morph';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { parseAiResponse } from '../../utils/aiResponseParser';
import { disposeSourceFile, getNodeLine, parseSourceFile } from '../../utils/astParser';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
const adrDirectorySegments = new Set(['adr', 'adrs', 'decisions']);
/** Below this share of documented public declarations, JSDoc coverage is flagged. */
const jsDocumentCoverageThreshold = 0.5;
const maxUndocumentedExamples = 5;
const maxReadmeLength = 10_000;
const maxContributingLength = 4000;

interface UndocumentedDeclaration {
  readonly name: string;
  readonly filePath: string;
  readonly line: number;
}

interface JsDocumentCoverageResult {
  readonly totalCount: number;
  readonly documentedCount: number;
  readonly undocumented: ReadonlyArray<UndocumentedDeclaration>;
}

interface PackageJsonScripts {
  readonly scripts?: Readonly<Record<string, string>>;
}

// The AI response is untrusted JSON — fields are typed as unknown and
// validated at the point of use rather than assumed to match this shape.
interface OnboardingAiJudgement {
  readonly score?: unknown;
  readonly gaps?: unknown;
}

function isPublicMethod(method: MethodDeclaration): boolean {
  return (
    !method.hasModifier(SyntaxKind.PrivateKeyword) &&
    !method.hasModifier(SyntaxKind.ProtectedKeyword) &&
    // ECMAScript private methods (#foo()) have no `private` modifier keyword —
    // their name node is a PrivateIdentifier instead.
    method.getNameNode().getKind() !== SyntaxKind.PrivateIdentifier
  );
}

interface PublicDeclaration {
  readonly name: string;
  readonly isDocumented: boolean;
  readonly line: number;
}

function isExportedFunctionInitializer(node: Node | undefined): boolean {
  return Node.isArrowFunction(node) || Node.isFunctionExpression(node);
}

/**
 * Finds exported const declarations initialized to an arrow function or
 * function expression, whether exported directly or re-exported later via
 * an export list. A JSDoc/TSDoc comment above one of these attaches to the
 * enclosing variable statement, not the variable declaration itself.
 */
function collectArrowFunctionExports(
  sourceFile: NonNullable<ReturnType<typeof parseSourceFile>>,
): ReadonlyArray<PublicDeclaration> {
  const seenNames = new Set<string>();
  const results: Array<PublicDeclaration> = [];

  const addIfFunctionLike = (declaration: VariableDeclaration | undefined): void => {
    if (!declaration) return;
    const name = declaration.getName();
    if (seenNames.has(name) || !isExportedFunctionInitializer(declaration.getInitializer())) return;

    seenNames.add(name);
    results.push({
      name,
      isDocumented: (declaration.getVariableStatement()?.getJsDocs().length ?? 0) > 0,
      line: getNodeLine(declaration),
    });
  };

  for (const statement of sourceFile.getVariableStatements()) {
    if (!statement.isExported()) continue;
    for (const declaration of statement.getDeclarations()) addIfFunctionLike(declaration);
  }

  for (const exportDeclaration of sourceFile.getExportDeclarations()) {
    if (exportDeclaration.getModuleSpecifier() !== undefined) continue;
    for (const namedExport of exportDeclaration.getNamedExports()) {
      const localName = namedExport.getNameNode().getText();
      const declaration = sourceFile
        .getVariableStatement(localName)
        ?.getDeclarations()
        .find((candidate) => candidate.getName() === localName);
      addIfFunctionLike(declaration);
    }
  }

  return results;
}

function collectPublicDeclarations(
  sourceFile: ReturnType<typeof parseSourceFile>,
): ReadonlyArray<PublicDeclaration> {
  if (!sourceFile) return [];

  const declarations: Array<PublicDeclaration> = [];

  for (const functionDeclaration of sourceFile.getFunctions()) {
    if (!functionDeclaration.isExported()) continue;
    declarations.push({
      name: functionDeclaration.getName() ?? '(anonymous function)',
      isDocumented: functionDeclaration.getJsDocs().length > 0,
      line: getNodeLine(functionDeclaration),
    });
  }

  for (const classDeclaration of sourceFile.getClasses()) {
    if (!classDeclaration.isExported()) continue;
    const className = classDeclaration.getName() ?? '(anonymous class)';
    declarations.push({
      name: className,
      isDocumented: classDeclaration.getJsDocs().length > 0,
      line: getNodeLine(classDeclaration),
    });

    for (const method of classDeclaration.getMethods()) {
      if (!isPublicMethod(method)) continue;
      declarations.push({
        name: `${className}.${method.getName()}`,
        isDocumented: method.getJsDocs().length > 0,
        line: getNodeLine(method),
      });
    }
  }

  declarations.push(...collectArrowFunctionExports(sourceFile));

  return declarations;
}

async function computeJsDocumentCoverage(
  context: AuditContext,
  sourceFiles: ReadonlyArray<string>,
): Promise<JsDocumentCoverageResult> {
  let totalCount = 0;
  let documentedCount = 0;
  const undocumented: Array<UndocumentedDeclaration> = [];

  for (const file of sourceFiles) {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    try {
      const content = await context.readFile(file);
      const sourceFile = parseSourceFile(relativePath, content);
      if (!sourceFile) continue;

      try {
        for (const declaration of collectPublicDeclarations(sourceFile)) {
          totalCount += 1;
          if (declaration.isDocumented) {
            documentedCount += 1;
          } else {
            undocumented.push({
              name: declaration.name,
              filePath: relativePath,
              line: declaration.line,
            });
          }
        }
      } finally {
        disposeSourceFile(sourceFile);
      }
    } catch {
      // Ignore read/parse errors
    }
  }

  return { totalCount, documentedCount, undocumented };
}

function findAdrFileCount(
  context: AuditContext,
  gitignoreFilter: Awaited<ReturnType<typeof createGitignoreFilter>>,
): number {
  let count = 0;
  for (const file of context.files) {
    const relativePath = toRelativePosixPath(file, context.projectRoot);
    if (gitignoreFilter.ignores(relativePath)) continue;
    if (
      !relativePath.toLowerCase().endsWith('.md') &&
      !relativePath.toLowerCase().endsWith('.mdx')
    ) {
      continue;
    }

    const segments = relativePath.toLowerCase().split('/');
    if (segments.some((segment) => adrDirectorySegments.has(segment))) count += 1;
  }
  return count;
}

function buildOnboardingPrompt(
  readmeContent: string,
  contributingContent: string,
  scripts: ReadonlyArray<string>,
): string {
  return `You are evaluating whether a new developer, with no prior context, could successfully clone this repository and get it running using ONLY the documentation below.

README:
${readmeContent}
${contributingContent ? `\nCONTRIBUTING guide:\n${contributingContent}\n` : ''}
Available package.json scripts: ${scripts.length > 0 ? scripts.join(', ') : 'none found'}

Judge strictly: are prerequisites, install steps, how to run the project, and how to run tests all clearly documented? Identify concrete, specific gaps (e.g. "no Node version specified", "no instructions for running tests", "required environment variables aren't documented").

Output a JSON object with this exact format:
{
  "score": <number 0-100, 100 = a newcomer could set up and run the project with zero friction>,
  "gaps": ["<specific gap 1>", "<specific gap 2>"]
}
Only list genuine, concrete gaps. If the docs are sufficient, return a high score and an empty gaps array.`;
}

function severityForAiScore(score: number): Severity {
  if (score < 40) return 'high';
  if (score < 70) return 'medium';
  return 'low';
}

function deductionForSeverity(severity: Severity): number {
  if (severity === 'high') return 30;
  if (severity === 'medium') return 18;
  if (severity === 'low') return 8;
  return 0;
}

export class OnboardingReadinessAspect implements AuditAspect {
  public readonly id = 'onboarding-readiness' as AspectId;
  public readonly name = 'Onboarding Readiness';
  public readonly aiMode = 'optional' as const;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);
    const coverage = await computeJsDocumentCoverage(context, sourceFiles);

    if (coverage.totalCount > 0) {
      const coverageRatio = coverage.documentedCount / coverage.totalCount;
      if (coverageRatio < jsDocumentCoverageThreshold) {
        const percentage = Math.round(coverageRatio * 100);
        issues.push({
          severity: coverageRatio < 0.25 ? 'high' : 'medium',
          confidence: 'high',
          message: `Only ${percentage.toString()}% of public functions/methods (${coverage.documentedCount.toString()}/${coverage.totalCount.toString()}) have JSDoc/TSDoc comments`,
          recommendation:
            'Add JSDoc/TSDoc comments to exported functions, classes, and public methods so the public API is self-documenting.',
        });

        for (const undocumented of coverage.undocumented.slice(0, maxUndocumentedExamples)) {
          issues.push({
            severity: 'info',
            confidence: 'high',
            message: `"${undocumented.name}" is exported but has no JSDoc/TSDoc comment`,
            filePath: undocumented.filePath,
            line: undocumented.line,
            recommendation:
              'Add a JSDoc/TSDoc comment describing purpose, parameters, and return value.',
          });
        }
      }
    }

    const adrFileCount = findAdrFileCount(context, gitignoreFilter);
    if (adrFileCount === 0) {
      issues.push({
        severity: 'medium',
        confidence: 'high',
        message: 'No Architecture Decision Records (ADRs) found',
        recommendation:
          'Add an ADR directory (e.g. docs/adr/) documenting the reasoning behind major architectural choices, so newcomers understand why the system is built the way it is.',
      });
    }

    const readmeContent = await this.readReadmeContent(context);
    if (!readmeContent) {
      issues.push({
        severity: 'high',
        confidence: 'high',
        message: 'No README found',
        recommendation:
          'Add a README.md with prerequisites, setup, and run instructions so newcomers can get started without asking around.',
      });
    }

    const aiIssue = await this.buildAiIssue(context, readmeContent);
    if (aiIssue) issues.push(aiIssue);

    const totalDeduction = issues.reduce(
      (sum, issue) => sum + deductionForSeverity(issue.severity),
      0,
    );
    const score = Math.max(0, 100 - totalDeduction);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} onboarding readiness gap(s).`
          : 'No onboarding readiness gaps found.',
      details: `Checked JSDoc/TSDoc coverage (${coverage.documentedCount.toString()}/${coverage.totalCount.toString()} public declaration(s) documented), ADR presence (${adrFileCount.toString()} file(s) found)${context.aiService ? ', and AI-judged setup/run clarity' : ' (AI setup judgement skipped — no AI service configured)'}.`,
      issues,
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async readReadmeContent(context: AuditContext): Promise<string> {
    for (const file of ['README.md', 'readme.md', 'README.txt']) {
      if (await context.fileExists(file)) {
        return context.readFile(file);
      }
    }
    return '';
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async buildAiIssue(
    context: AuditContext,
    readmeContent: string,
  ): Promise<AuditIssue | undefined> {
    if (!context.aiService || !readmeContent) return undefined;

    try {
      let contributingContent = '';
      if (await context.fileExists('CONTRIBUTING.md')) {
        contributingContent = await context.readFile('CONTRIBUTING.md');
      }

      let scripts: ReadonlyArray<string> = [];
      if (await context.fileExists('package.json')) {
        try {
          const packageJson = JSON.parse(
            await context.readFile('package.json'),
          ) as PackageJsonScripts;
          scripts = Object.keys(packageJson.scripts ?? {});
        } catch {
          // Ignore invalid package.json
        }
      }

      const prompt = buildOnboardingPrompt(
        readmeContent.slice(0, maxReadmeLength),
        contributingContent.slice(0, maxContributingLength),
        scripts,
      );
      const response = await context.aiService.generate(
        prompt,
        'You are an automated code analysis tool. Output only valid JSON. No markdown code blocks.',
      );
      const parsed = parseAiResponse<OnboardingAiJudgement>(response);

      const gaps = Array.isArray(parsed.gaps)
        ? parsed.gaps.filter((gap): gap is string => typeof gap === 'string')
        : [];
      if (gaps.length === 0) return undefined;

      const score =
        typeof parsed.score === 'number' && Number.isFinite(parsed.score)
          ? Math.min(100, Math.max(0, parsed.score))
          : 50;
      return {
        severity: severityForAiScore(score),
        confidence: 'medium',
        message: `AI: newcomer setup friction detected (${gaps.length.toString()} gap(s)) — ${gaps.slice(0, 3).join('; ')}`,
        recommendation: 'Address the identified onboarding gaps in the README/CONTRIBUTING docs.',
      };
    } catch {
      return undefined;
    }
  }
}
