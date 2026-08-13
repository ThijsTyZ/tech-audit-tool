import {
  SyntaxKind,
  type ClassDeclaration,
  type FunctionDeclaration,
  type MethodDeclaration,
} from 'ts-morph';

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

interface OnboardingAiJudgement {
  readonly score?: number;
  readonly gaps?: ReadonlyArray<string>;
}

function isPublicMethod(method: MethodDeclaration): boolean {
  return (
    !method.hasModifier(SyntaxKind.PrivateKeyword) &&
    !method.hasModifier(SyntaxKind.ProtectedKeyword)
  );
}

function collectPublicDeclarations(
  sourceFile: ReturnType<typeof parseSourceFile>,
): ReadonlyArray<{ readonly name: string; readonly isDocumented: boolean; readonly line: number }> {
  if (!sourceFile) return [];

  const declarations: Array<{
    readonly name: string;
    readonly isDocumented: boolean;
    readonly line: number;
  }> = [];

  const addDeclaration = (
    name: string,
    node: FunctionDeclaration | ClassDeclaration | MethodDeclaration,
  ): void => {
    declarations.push({
      name,
      isDocumented: node.getJsDocs().length > 0,
      line: getNodeLine(node),
    });
  };

  for (const functionDeclaration of sourceFile.getFunctions()) {
    if (!functionDeclaration.isExported()) continue;
    addDeclaration(functionDeclaration.getName() ?? '(anonymous function)', functionDeclaration);
  }

  for (const classDeclaration of sourceFile.getClasses()) {
    if (!classDeclaration.isExported()) continue;
    const className = classDeclaration.getName() ?? '(anonymous class)';
    addDeclaration(className, classDeclaration);

    for (const method of classDeclaration.getMethods()) {
      if (!isPublicMethod(method)) continue;
      addDeclaration(`${className}.${method.getName()}`, method);
    }
  }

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

    const aiIssue = await this.buildAiIssue(context);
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
  private async buildAiIssue(context: AuditContext): Promise<AuditIssue | undefined> {
    if (!context.aiService) return undefined;

    try {
      let readmeContent = '';
      for (const file of ['README.md', 'readme.md', 'README.txt']) {
        if (await context.fileExists(file)) {
          readmeContent = await context.readFile(file);
          break;
        }
      }
      if (!readmeContent) return undefined;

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

      const gaps = parsed.gaps ?? [];
      if (gaps.length === 0) return undefined;

      const score = parsed.score ?? 50;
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
