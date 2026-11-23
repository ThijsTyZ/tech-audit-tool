import { Node, SyntaxKind, type MethodDeclaration, type VariableDeclaration } from 'ts-morph';
import { z } from 'zod';

import {
  type AiAnalysisCoverage,
  type AspectCacheInput,
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { coverageOf, requestAiJson, scoreSchema } from '../../utils/aiStructuredResponse';
import { disposeSourceFile, getNodeLine, parseSourceFile } from '../../utils/astParser';
import {
  createGitignoreFilter,
  fileFilters,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { withUntrustedDataPolicy, wrapUntrustedData } from '../../utils/promptContext';
import { timeDependentCacheTtlMs } from '../../utils/resultCache';

const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx'];
const adrDirectorySegments = new Set(['adr', 'adrs', 'decisions']);
/** Below this share of documented public declarations, JSDoc coverage is flagged. */
const jsDocumentCoverageThreshold = 0.5;
/** At or above this share, API documentation counts as a "good" contributing factor. */
const jsDocumentCoverageGoodThreshold = 0.8;
const maxUndocumentedExamples = 5;
const maxReadmeLength = 10_000;
const maxContributingLength = 4000;

/** How far back git history is read when measuring contributor concentration. */
const busFactorLookbackDays = 365;
/** Cap on commits scanned so the git walk stays bounded on long-lived repos. */
const maxCommitsForBusFactor = 3000;
/** Areas with fewer recent commits than this are too quiet to judge concentration. */
const minAreaCommitsForConcentration = 5;
/** One author owning at least this share of an area's commits is a knowledge-concentration risk. */
const areaDominanceThreshold = 0.8;
const maxConcentratedAreasToReport = 8;
/**
 * Marks an author line in the `git log --name-only` output parsed by
 * `analyzeBusFactor`. A control character never occurs in a file path, so it
 * unambiguously separates the per-commit author from the file list.
 */
const authorLinePrefix = '\u0001';
/** Bot committers hold no institutional knowledge, so they are ignored for bus factor. */
const botAuthorNames = new Set([
  'dependabot',
  'renovate',
  'renovate-bot',
  'github-actions',
  'snyk-bot',
  'greenkeeper',
  'mergify',
]);

type FactorRating = 'good' | 'fair' | 'poor' | 'not assessed';
type AiJudgementStatus = 'sufficient' | 'gaps' | 'unavailable';

interface ContributingFactor {
  readonly name: string;
  readonly rating: FactorRating;
  readonly note: string;
}

interface AreaConcentration {
  readonly area: string;
  readonly topAuthorShare: number;
  readonly commitCount: number;
}

interface BusFactorAnalysis {
  /** Number of top contributors who together authored at least half of the recent commits. */
  readonly busFactor: number;
  readonly authorCount: number;
  readonly totalCommits: number;
  readonly concentratedAreas: ReadonlyArray<AreaConcentration>;
  /** True when more commits touched the project in the window than `maxCommitsForBusFactor`. */
  readonly isTruncated: boolean;
}

interface AiJudgementResult {
  readonly status: AiJudgementStatus;
  readonly issue: AuditIssue | undefined;
  /** Undefined when no AI call was made. */
  readonly coverage: AiAnalysisCoverage | undefined;
}

interface TestRunnabilityResult {
  readonly rating: FactorRating;
  readonly issue: AuditIssue | undefined;
}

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

// The AI response is untrusted JSON: a response without a `gaps` array is rejected (no
// assessment rather than a clean bill of health), and a gap that is not a string is dropped.
const onboardingJudgementSchema = z.object({
  score: scoreSchema.optional(),
  gaps: z.array(z.string()),
});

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

function isTestFilePath(filePath: string): boolean {
  const normalized = filePath.replaceAll('\\', '/').toLowerCase();
  return (
    /\.(test|spec)\.[cm]?[jt]sx?$/.test(normalized) ||
    normalized.includes('/__tests__/') ||
    normalized.startsWith('__tests__/')
  );
}

function isBotAuthor(authorName: string): boolean {
  const normalized = authorName.toLowerCase();
  return normalized.endsWith('[bot]') || botAuthorNames.has(normalized);
}

/**
 * Buckets a file into a coarse "area" (its top two path segments) so knowledge
 * concentration is measured per subsystem rather than per file.
 */
function toAreaKey(relativePosixPath: string): string {
  const segments = relativePosixPath.split('/').filter((segment) => segment !== '');
  if (segments.length <= 1) return '(repository root)';
  if (segments.length === 2) return segments[0] ?? '(repository root)';
  return `${segments[0] ?? ''}/${segments[1] ?? ''}`;
}

function computeBusFactor(authorCommitCounts: ReadonlyArray<number>, totalCommits: number): number {
  const sorted = [...authorCommitCounts].toSorted((first, second) => second - first);
  let cumulative = 0;
  let busFactor = 0;
  for (const count of sorted) {
    cumulative += count;
    busFactor += 1;
    if (cumulative * 2 >= totalCommits) break;
  }
  return busFactor;
}

function collectConcentratedAreas(
  areaAuthorCommits: ReadonlyMap<string, ReadonlyMap<string, number>>,
): ReadonlyArray<AreaConcentration> {
  const concentrated: Array<AreaConcentration> = [];

  for (const [area, authorCounts] of areaAuthorCommits) {
    const counts = [...authorCounts.values()];
    const commitCount = counts.reduce((sum, count) => sum + count, 0);
    if (commitCount < minAreaCommitsForConcentration) continue;

    const topAuthorShare = Math.max(...counts) / commitCount;
    if (authorCounts.size === 1 || topAuthorShare >= areaDominanceThreshold) {
      concentrated.push({ area, topAuthorShare, commitCount });
    }
  }

  return concentrated
    .toSorted(
      (first, second) =>
        second.topAuthorShare - first.topAuthorShare || second.commitCount - first.commitCount,
    )
    .slice(0, maxConcentratedAreasToReport);
}

/**
 * Measures contributor concentration ("bus factor") from git history: how many
 * top contributors it takes to account for half of the recent commits, plus the
 * areas where a single contributor owns nearly everything. Returns `undefined`
 * when history cannot be read (not a git repository, or no source commits in the
 * lookback window) so callers can degrade gracefully.
 */
async function analyzeBusFactor(
  context: AuditContext,
  knownSourceFiles: ReadonlySet<string>,
): Promise<BusFactorAnalysis | undefined> {
  if (knownSourceFiles.size === 0) return undefined;

  // `git log --name-only` always prints paths relative to the repository root
  // (the monorepo root in a workspace), regardless of the process working
  // directory, so they are re-rooted to the project before being matched
  // against `knownSourceFiles`. Same approach as the risk-hotspot aspect.
  const gitRoot = context.monorepoRoot ?? context.projectRoot;
  const subProjectPrefix = toRelativePosixPath(context.projectRoot, gitRoot);
  const sinceArgument = `--since=${busFactorLookbackDays.toString()} days ago`;

  let countOutput: string;
  let logOutput: string;
  try {
    countOutput = await context.execCommandWithArgs('git', [
      'rev-list',
      '--count',
      '--no-merges',
      sinceArgument,
      'HEAD',
      '--',
      '.',
    ]);
    logOutput = await context.execCommandWithArgs('git', [
      'log',
      '-n',
      maxCommitsForBusFactor.toString(),
      '--no-merges',
      sinceArgument,
      '--name-only',
      `--pretty=format:${authorLinePrefix}%an`,
      '--',
      '.',
    ]);
  } catch {
    return undefined;
  }

  const totalCommitsInWindow = Number.parseInt(countOutput.trim(), 10);
  const isTruncated =
    Number.isFinite(totalCommitsInWindow) && totalCommitsInWindow > maxCommitsForBusFactor;

  const globalCommitsByAuthor = new Map<string, number>();
  const areaAuthorCommits = new Map<string, Map<string, number>>();

  let currentAuthor: string | undefined;
  let isCurrentAuthorCounted = false;
  const areasTouchedInCurrentCommit = new Set<string>();

  for (const rawLine of logOutput.split('\n')) {
    if (rawLine.startsWith(authorLinePrefix)) {
      currentAuthor = rawLine.slice(authorLinePrefix.length).trim() || undefined;
      isCurrentAuthorCounted = false;
      areasTouchedInCurrentCommit.clear();
      continue;
    }

    const filePath = rawLine.trim();
    if (filePath === '' || currentAuthor === undefined || isBotAuthor(currentAuthor)) continue;

    let projectRelativePath: string | undefined = filePath;
    if (subProjectPrefix !== '') {
      projectRelativePath = filePath.startsWith(`${subProjectPrefix}/`)
        ? filePath.slice(subProjectPrefix.length + 1)
        : undefined;
    }
    if (projectRelativePath === undefined || !knownSourceFiles.has(projectRelativePath)) continue;

    if (!isCurrentAuthorCounted) {
      globalCommitsByAuthor.set(currentAuthor, (globalCommitsByAuthor.get(currentAuthor) ?? 0) + 1);
      isCurrentAuthorCounted = true;
    }

    const area = toAreaKey(projectRelativePath);
    if (!areasTouchedInCurrentCommit.has(area)) {
      areasTouchedInCurrentCommit.add(area);
      const authorCounts = areaAuthorCommits.get(area) ?? new Map<string, number>();
      authorCounts.set(currentAuthor, (authorCounts.get(currentAuthor) ?? 0) + 1);
      areaAuthorCommits.set(area, authorCounts);
    }
  }

  const authorCommitCounts = [...globalCommitsByAuthor.values()];
  const totalCommits = authorCommitCounts.reduce((sum, count) => sum + count, 0);
  if (totalCommits === 0) return undefined;

  return {
    busFactor: computeBusFactor(authorCommitCounts, totalCommits),
    authorCount: globalCommitsByAuthor.size,
    totalCommits,
    concentratedAreas: collectConcentratedAreas(areaAuthorCommits),
    isTruncated,
  };
}

function buildBusFactorIssues(busFactor: BusFactorAnalysis | undefined): ReadonlyArray<AuditIssue> {
  if (busFactor === undefined) return [];

  const issues: Array<AuditIssue> = [];
  const windowLabel = `the last ${busFactorLookbackDays.toString()} days`;

  if (busFactor.authorCount <= 1) {
    issues.push({
      severity: 'info',
      confidence: 'medium',
      message: `Only one contributor authored source changes in ${windowLabel} — all project knowledge is concentrated in one person`,
      recommendation:
        'Bring in additional contributors and keep documentation current so the project can survive that person becoming unavailable.',
    });
  } else if (busFactor.busFactor <= 1) {
    issues.push({
      severity: 'medium',
      confidence: 'medium',
      message: `Bus factor of 1: a single contributor authored at least half of the commits in ${windowLabel} (${busFactor.authorCount.toString()} contributors total)`,
      recommendation:
        'Spread ownership through pairing, review rotation, and documentation so no single person is a single point of failure.',
    });
  } else if (busFactor.busFactor === 2) {
    issues.push({
      severity: 'low',
      confidence: 'medium',
      message: `Bus factor of 2: just two contributors authored at least half of the commits in ${windowLabel}`,
      recommendation:
        'Widen the contributor base so critical knowledge is not held by only two people.',
    });
  }

  for (const area of busFactor.concentratedAreas) {
    issues.push({
      severity: 'info',
      confidence: 'medium',
      message: `Knowledge concentration in \`${area.area}\`: one contributor authored ${Math.round(area.topAuthorShare * 100).toString()}% of its ${area.commitCount.toString()} recent commit(s)`,
      recommendation:
        'Involve other contributors in this area through review and pairing to lower the ramp-up risk for newcomers.',
    });
  }

  return issues;
}

interface FactorInputs {
  readonly coverageRatio: number | undefined;
  readonly adrFileCount: number;
  readonly hasReadme: boolean;
  readonly aiStatus: AiJudgementStatus;
  readonly testRunnability: FactorRating;
  readonly busFactor: BusFactorAnalysis | undefined;
}

function apiDocumentationFactor(coverageRatio: number | undefined): ContributingFactor {
  const name = 'API documentation';
  if (coverageRatio === undefined) {
    return {
      name,
      rating: 'not assessed',
      note: 'No exported functions, classes, or public methods found.',
    };
  }

  const percentage = `${Math.round(coverageRatio * 100).toString()}%`;
  if (coverageRatio >= jsDocumentCoverageGoodThreshold) {
    return { name, rating: 'good', note: `${percentage} of the public API carries JSDoc/TSDoc.` };
  }
  if (coverageRatio >= jsDocumentCoverageThreshold) {
    return { name, rating: 'fair', note: `${percentage} of the public API carries JSDoc/TSDoc.` };
  }
  return {
    name,
    rating: 'poor',
    note: `Only ${percentage} of the public API carries JSDoc/TSDoc.`,
  };
}

function adrFactor(adrFileCount: number): ContributingFactor {
  const name = 'Architecture decision records';
  return adrFileCount > 0
    ? { name, rating: 'good', note: `${adrFileCount.toString()} ADR file(s) found.` }
    : { name, rating: 'poor', note: 'No ADR directory (e.g. docs/adr/) found.' };
}

function setupDocumentationFactor(
  hasReadme: boolean,
  aiStatus: AiJudgementStatus,
): ContributingFactor {
  const name = 'Setup & run instructions';
  if (!hasReadme) {
    return { name, rating: 'poor', note: 'No README found.' };
  }
  if (aiStatus === 'gaps') {
    return { name, rating: 'fair', note: 'README present; AI review found newcomer setup gaps.' };
  }
  if (aiStatus === 'sufficient') {
    return { name, rating: 'good', note: 'README present; AI review found no setup gaps.' };
  }
  return { name, rating: 'good', note: 'README present (deeper AI setup review not available).' };
}

function testRunnabilityFactor(rating: FactorRating): ContributingFactor {
  const name = 'Test runnability';
  const noteByRating: Readonly<Record<FactorRating, string>> = {
    good: 'A runnable `test` script is defined in package.json.',
    fair: 'A `test` script is defined but may not run the full suite.',
    poor: 'Test files exist but no runnable `test` script is defined in package.json.',
    'not assessed': 'No `test` script or test files detected.',
  };
  return { name, rating, note: noteByRating[rating] };
}

function knowledgeDistributionFactor(busFactor: BusFactorAnalysis | undefined): ContributingFactor {
  const name = 'Knowledge distribution (bus factor)';
  if (busFactor === undefined) {
    return {
      name,
      rating: 'not assessed',
      note: 'Git history unavailable — run inside a git repository to measure this.',
    };
  }

  const windowLabel = `over the last ${busFactorLookbackDays.toString()} days`;
  if (busFactor.authorCount <= 1) {
    return {
      name,
      rating: 'poor',
      note: `A single contributor authored every source change ${windowLabel}.`,
    };
  }
  if (busFactor.busFactor <= 1) {
    return {
      name,
      rating: 'poor',
      note: `Bus factor 1 — one of ${busFactor.authorCount.toString()} contributors authored at least half the commits ${windowLabel}.`,
    };
  }
  if (busFactor.busFactor === 2 || busFactor.concentratedAreas.length > 0) {
    const areaClause =
      busFactor.concentratedAreas.length > 0
        ? `, ${busFactor.concentratedAreas.length.toString()} area(s) owned by one contributor`
        : '';
    return {
      name,
      rating: 'fair',
      note: `Bus factor ${busFactor.busFactor.toString()}${areaClause} ${windowLabel}.`,
    };
  }
  return {
    name,
    rating: 'good',
    note: `Bus factor ${busFactor.busFactor.toString()} — knowledge is spread across contributors ${windowLabel}.`,
  };
}

function buildContributingFactors(inputs: FactorInputs): ReadonlyArray<ContributingFactor> {
  return [
    apiDocumentationFactor(inputs.coverageRatio),
    adrFactor(inputs.adrFileCount),
    setupDocumentationFactor(inputs.hasReadme, inputs.aiStatus),
    testRunnabilityFactor(inputs.testRunnability),
    knowledgeDistributionFactor(inputs.busFactor),
  ];
}

function renderFactorsTable(factors: ReadonlyArray<ContributingFactor>): string {
  const header = '| Factor | Rating | Notes |\n| --- | --- | --- |';
  const rows = factors.map((factor) => `| ${factor.name} | ${factor.rating} | ${factor.note} |`);
  return [header, ...rows].join('\n');
}

function buildDetails(
  factors: ReadonlyArray<ContributingFactor>,
  hasAiService: boolean,
  busFactor: BusFactorAnalysis | undefined,
): string {
  const intro = hasAiService
    ? 'Onboarding readiness is scored from the contributing factors below.'
    : 'Onboarding readiness is scored from the contributing factors below (AI setup judgement skipped — no AI service configured).';
  const truncationNote =
    busFactor?.isTruncated === true
      ? `\n\nContributor history is truncated to the most recent ${maxCommitsForBusFactor.toString()} commits within the ${busFactorLookbackDays.toString()}-day window.`
      : '';
  return `${intro}\n\n${renderFactorsTable(factors)}${truncationNote}`;
}

function buildOnboardingPrompt(
  readmeContent: string,
  contributingContent: string,
  scripts: ReadonlyArray<string>,
): string {
  return `You are evaluating whether a new developer, with no prior context, could successfully clone this repository and get it running using ONLY the documentation below.

README:
${wrapUntrustedData('README', readmeContent)}
${contributingContent ? `\nCONTRIBUTING guide:\n${wrapUntrustedData('CONTRIBUTING guide', contributingContent)}\n` : ''}
Available package.json scripts:
${wrapUntrustedData('package.json scripts', scripts.length > 0 ? scripts.join(', ') : 'none found')}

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
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['git-head'];
  public readonly cacheTtlMs = timeDependentCacheTtlMs;

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);
    const coverage = await computeJsDocumentCoverage(context, sourceFiles);

    const coverageRatio =
      coverage.totalCount > 0 ? coverage.documentedCount / coverage.totalCount : undefined;
    if (coverageRatio !== undefined && coverageRatio < jsDocumentCoverageThreshold) {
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

    const scripts = await this.readPackageScripts(context);

    const aiJudgement = await this.buildAiJudgement(context, readmeContent, scripts);
    if (aiJudgement.issue) issues.push(aiJudgement.issue);

    const testRunnability = this.assessTestRunnability(context, scripts);
    if (testRunnability.issue) issues.push(testRunnability.issue);

    const busFactor = await analyzeBusFactor(
      context,
      this.collectProjectSourceFiles(context, gitignoreFilter),
    );
    issues.push(...buildBusFactorIssues(busFactor));

    const factors = buildContributingFactors({
      coverageRatio,
      adrFileCount,
      hasReadme: readmeContent !== '',
      aiStatus: aiJudgement.status,
      testRunnability: testRunnability.rating,
      busFactor,
    });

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
          ? `Found ${issues.length.toString()} onboarding readiness gap(s) across ${factors.length.toString()} contributing factor(s).`
          : `No onboarding readiness gaps found across ${factors.length.toString()} contributing factor(s).`,
      details: buildDetails(factors, context.aiService !== undefined, busFactor),
      issues,
      ...(aiJudgement.coverage === undefined ? {} : { aiCoverage: aiJudgement.coverage }),
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private collectProjectSourceFiles(
    context: AuditContext,
    gitignoreFilter: Awaited<ReturnType<typeof createGitignoreFilter>>,
  ): ReadonlySet<string> {
    return new Set(
      context.files
        .filter(
          (file) =>
            sourceExtensions.some((extension) => file.endsWith(extension)) &&
            !gitignoreFilter.ignores(toRelativePosixPath(file, context.projectRoot)) &&
            fileFilters.isSourceFile(file),
        )
        .map((file) => toRelativePosixPath(file, context.projectRoot)),
    );
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private assessTestRunnability(
    context: AuditContext,
    scripts: Readonly<Record<string, string>>,
  ): TestRunnabilityResult {
    const testScript = scripts['test'];
    const hasRunnableTestScript =
      testScript !== undefined &&
      testScript.trim() !== '' &&
      !/no test specified/i.test(testScript);
    if (hasRunnableTestScript) {
      return { rating: 'good', issue: undefined };
    }

    const hasTestFiles = context.files.some((file) => isTestFilePath(file));
    if (hasTestFiles) {
      return {
        rating: 'poor',
        issue: {
          severity: 'low',
          confidence: 'high',
          message:
            'Test files are present but package.json defines no runnable `test` script — newcomers have no documented way to run the suite',
          recommendation: 'Add a `test` script to package.json that runs the test suite.',
        },
      };
    }

    return { rating: 'not assessed', issue: undefined };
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
  private async readPackageScripts(
    context: AuditContext,
  ): Promise<Readonly<Record<string, string>>> {
    if (!(await context.fileExists('package.json'))) return {};
    try {
      const packageJson = JSON.parse(await context.readFile('package.json')) as PackageJsonScripts;
      return packageJson.scripts ?? {};
    } catch {
      return {};
    }
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async buildAiJudgement(
    context: AuditContext,
    readmeContent: string,
    scripts: Readonly<Record<string, string>>,
  ): Promise<AiJudgementResult> {
    if (!context.aiService || !readmeContent) {
      return { status: 'unavailable', issue: undefined, coverage: undefined };
    }

    let contributingContent = '';
    try {
      if (await context.fileExists('CONTRIBUTING.md')) {
        contributingContent = await context.readFile('CONTRIBUTING.md');
      }
    } catch {
      // An unreadable CONTRIBUTING.md is judged as absent.
    }

    try {
      const response = await requestAiJson(context.aiService, {
        prompt: buildOnboardingPrompt(
          readmeContent.slice(0, maxReadmeLength),
          contributingContent.slice(0, maxContributingLength),
          Object.keys(scripts),
        ),
        systemPrompt: withUntrustedDataPolicy(
          'You are an automated code analysis tool. Output only valid JSON. No markdown code blocks.',
        ),
        schema: onboardingJudgementSchema,
        schemaName: 'onboarding_judgement',
      });
      const coverage = coverageOf(response);
      const { gaps, score = 50 } = response.value;
      if (gaps.length === 0) return { status: 'sufficient', issue: undefined, coverage };

      return {
        status: 'gaps',
        issue: {
          severity: severityForAiScore(score),
          confidence: 'medium',
          message: `AI: newcomer setup friction detected (${gaps.length.toString()} gap(s)) — ${gaps.slice(0, 3).join('; ')}`,
          recommendation: 'Address the identified onboarding gaps in the README/CONTRIBUTING docs.',
        },
        coverage,
      };
    } catch (error) {
      // The other factors still stand; the report shows that the AI judgement did not happen.
      console.warn('AI onboarding judgement failed:', error);
      return {
        status: 'unavailable',
        issue: undefined,
        coverage: {
          analysedChunkCount: 0,
          totalChunkCount: 1,
          isTruncated: false,
          invalidItemCount: 0,
        },
      };
    }
  }
}
