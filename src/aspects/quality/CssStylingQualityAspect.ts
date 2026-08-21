import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { buildLineIndex, getLineNumber } from '../../utils/lineIndex';
import { extractChangedLineRangesByFile, type LineRange } from '../../utils/unifiedDiff';

const cssExtensions = ['.css', '.scss', '.sass', '.less'] as const;
const markupExtensions = ['.tsx', '.jsx', '.vue', '.svelte', '.html'] as const;

const importantPattern = /!\s*important/g;
const inlineStylePattern = /\bstyle\s*=\s*(?:\{\{|["'])/g;
// A raw numeric z-index declaration — excludes `var(...)`, SCSS `$vars`, and
// Less `@vars`, which are already tied to a shared token.
const zindexPattern = /\bz-index\s*:\s*(-?\d+)\s*[;}]/g;
// Excludes file paths and decimals.
const classSelectorPattern = /(?<=^|[\s,{}>+~&(])\.([A-Za-z_-][\w-]*)/gm;
const identifierTokenPattern = /[A-Za-z_][\w-]*/g;

const zindexSprawlThreshold = 3;
const extremeZindexThreshold = 999;

function findAllMatches(content: string, pattern: RegExp): ReadonlyArray<RegExpMatchArray> {
  return [...content.matchAll(pattern)];
}

function detectImportantOveruse(
  content: string,
  relativePath: string,
  lineIndex: ReadonlyArray<number>,
): ReadonlyArray<AuditIssue> {
  return findAllMatches(content, importantPattern).map((match) => ({
    severity: 'low',
    confidence: 'medium',
    message: '`!important` override used',
    filePath: relativePath,
    line: getLineNumber(lineIndex, match.index ?? 0),
    recommendation:
      'Prefer resolving specificity/cascade conflicts over reaching for `!important`, which makes future overrides progressively harder.',
  }));
}

function detectInlineStyles(
  content: string,
  relativePath: string,
  lineIndex: ReadonlyArray<number>,
): ReadonlyArray<AuditIssue> {
  return findAllMatches(content, inlineStylePattern).map((match) => ({
    severity: 'low',
    confidence: 'low',
    message: 'Inline style used instead of a class/design token',
    filePath: relativePath,
    line: getLineNumber(lineIndex, match.index ?? 0),
    recommendation:
      'Move this styling into a class or design token so it stays consistent with the rest of the UI and can be themed/reused.',
  }));
}

interface ZindexDeclaration {
  readonly value: number;
  readonly line: number;
}

function detectZindexDeclarations(
  content: string,
  lineIndex: ReadonlyArray<number>,
): ReadonlyArray<ZindexDeclaration> {
  const declarations: Array<ZindexDeclaration> = [];
  for (const match of findAllMatches(content, zindexPattern)) {
    const rawValue = match[1];
    if (rawValue === undefined) continue;
    declarations.push({
      value: Number(rawValue),
      line: getLineNumber(lineIndex, match.index ?? 0),
    });
  }
  return declarations;
}

function buildZindexIssues(
  declarations: ReadonlyArray<ZindexDeclaration>,
  relativePath: string,
): ReadonlyArray<AuditIssue> {
  return declarations.map(({ value, line }) => {
    const isExtreme = Math.abs(value) >= extremeZindexThreshold;
    return {
      severity: isExtreme ? ('medium' as const) : ('low' as const),
      confidence: 'medium' as const,
      message: isExtreme
        ? `Extreme z-index value ${value.toString()} — likely a hack to force stacking above everything else`
        : `Magic z-index value ${value.toString()} not tied to a shared scale/token`,
      filePath: relativePath,
      line,
      recommendation:
        'Define z-index values as tokens/constants on a shared scale (e.g. CSS custom properties) instead of ad-hoc numbers.',
    };
  });
}

interface ClassSelectorOccurrence {
  readonly name: string;
  readonly filePath: string;
  readonly line: number;
}

function extractClassSelectors(
  content: string,
  relativePath: string,
  lineIndex: ReadonlyArray<number>,
): ReadonlyArray<ClassSelectorOccurrence> {
  const occurrences: Array<ClassSelectorOccurrence> = [];
  for (const match of findAllMatches(content, classSelectorPattern)) {
    const name = match[1];
    if (name === undefined) continue;
    occurrences.push({
      name,
      filePath: relativePath,
      line: getLineNumber(lineIndex, match.index ?? 0),
    });
  }
  return occurrences;
}

function countIdentifierTokens(content: string, counts: Map<string, number>): void {
  for (const match of content.matchAll(identifierTokenPattern)) {
    const token = match[0];
    counts.set(token, (counts.get(token) ?? 0) + 1);
  }
}

async function getChangedRangesByFile(
  context: AuditContext,
): Promise<ReadonlyMap<string, ReadonlyArray<LineRange>>> {
  try {
    const diff = await context.getDiff();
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

export class CssStylingQualityAspect implements AuditAspect {
  public readonly id = 'css-styling-quality' as AspectId;
  public readonly name = 'CSS / Styling Quality';

  public async run(context: AuditContext): Promise<AspectResult> {
    const gitignoreFilter = await createGitignoreFilter(context);
    const cssFiles = await filterSourceFiles(context, gitignoreFilter, [...cssExtensions]);
    const markupFiles = await filterSourceFiles(context, gitignoreFilter, [...markupExtensions]);

    if (cssFiles.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No CSS/styling files detected — skipping styling quality checks.',
        details: 'No .css, .scss, .sass, or .less files were found in the project.',
        issues: [],
      };
    }

    const changedRangesByFile = context.isPullRequestMode
      ? await getChangedRangesByFile(context)
      : undefined;

    const perLineIssues: Array<AuditIssue> = [];
    const allClassSelectors: Array<ClassSelectorOccurrence> = [];
    const zindexDeclarationsByValue = new Map<number, ZindexDeclaration>();

    for (const file of cssFiles) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        const lineIndex = buildLineIndex(content);
        const zindexDeclarations = detectZindexDeclarations(content, lineIndex);

        perLineIssues.push(
          ...detectImportantOveruse(content, relativePath, lineIndex),
          ...buildZindexIssues(zindexDeclarations, relativePath),
        );

        for (const declaration of zindexDeclarations) {
          if (!zindexDeclarationsByValue.has(declaration.value)) {
            zindexDeclarationsByValue.set(declaration.value, declaration);
          }
        }

        allClassSelectors.push(...extractClassSelectors(content, relativePath, lineIndex));
      } catch {
        // Ignore read errors
      }
    }

    for (const file of markupFiles) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        const lineIndex = buildLineIndex(content);

        perLineIssues.push(...detectInlineStyles(content, relativePath, lineIndex));
      } catch {
        // Ignore read errors
      }
    }

    const scopedPerLineIssues = changedRangesByFile
      ? this.filterIssuesToChangedRanges(perLineIssues, changedRangesByFile, context.projectRoot)
      : perLineIssues;

    // Dead-CSS and z-index-sprawl are project-wide, holistic checks rather
    // than something meaningfully anchored to a PR's changed lines, so they
    // only run outside PR mode (mirrors FeatureFlagHygieneAspect's dead-flag
    // handling).
    const holisticIssues: Array<AuditIssue> = context.isPullRequestMode
      ? []
      : [
          ...(await this.detectDeadClassSelectors(context, allClassSelectors, markupFiles)),
          ...this.detectZindexSprawl(zindexDeclarationsByValue),
        ];

    const allIssues = [...scopedPerLineIssues, ...holisticIssues];
    const score = calculateDensityScore(allIssues, cssFiles.length + markupFiles.length);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length > 0
          ? `Found ${allIssues.length.toString()} CSS/styling quality issue(s).`
          : 'No CSS/styling quality issues found.',
      details: `Scanned ${cssFiles.length.toString()} CSS-like file(s) and ${markupFiles.length.toString()} markup file(s) for !important overuse, inline styles, likely-dead CSS selectors, and z-index sprawl.`,
      issues: allIssues,
    };
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private filterIssuesToChangedRanges(
    issues: ReadonlyArray<AuditIssue>,
    changedRangesByFile: ReadonlyMap<string, ReadonlyArray<LineRange>>,
    projectRoot: string,
  ): ReadonlyArray<AuditIssue> {
    return issues.filter((issue) => {
      const { line, filePath } = issue;
      if (line === undefined || filePath === undefined) return false;
      const ranges = changedRangesByFile.get(path.resolve(projectRoot, filePath));
      if (!ranges) return false;
      return ranges.some((range) => line >= range.start && line <= range.end);
    });
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private async detectDeadClassSelectors(
    context: AuditContext,
    classSelectors: ReadonlyArray<ClassSelectorOccurrence>,
    markupFiles: ReadonlyArray<string>,
  ): Promise<ReadonlyArray<AuditIssue>> {
    if (classSelectors.length === 0) return [];

    // Every selector definition itself counts as one occurrence when tokens
    // are tallied below, so a name only reaches 1 total when nothing else in
    // the project references it.
    const occurrenceCounts = new Map<string, number>();

    const gitignoreFilter = await createGitignoreFilter(context);
    const cssFiles = await filterSourceFiles(context, gitignoreFilter, [...cssExtensions]);
    const searchFiles = [...new Set([...cssFiles, ...markupFiles])];

    for (const file of searchFiles) {
      try {
        const content = await context.readFile(file);
        countIdentifierTokens(content, occurrenceCounts);
      } catch {
        // Ignore read errors
      }
    }

    const seenNames = new Set<string>();
    const issues: Array<AuditIssue> = [];
    for (const { name, filePath, line } of classSelectors) {
      if (seenNames.has(name)) continue;
      seenNames.add(name);

      const count = occurrenceCounts.get(name) ?? 0;
      if (count > 1) continue;

      issues.push({
        severity: 'low',
        confidence: 'low',
        message: `CSS class ".${name}" has no matching usage found in the project — likely dead`,
        filePath,
        line,
        recommendation:
          "Remove this selector if it's unused, or verify it isn't referenced dynamically (e.g. via string concatenation or a CSS module map).",
      });
    }

    return issues;
  }

  // eslint-disable-next-line class-methods-use-this -- helper kept on the instance for cohesion
  private detectZindexSprawl(
    zindexDeclarationsByValue: ReadonlyMap<number, ZindexDeclaration>,
  ): ReadonlyArray<AuditIssue> {
    if (zindexDeclarationsByValue.size <= zindexSprawlThreshold) return [];

    const values = [...zindexDeclarationsByValue.keys()].toSorted((a, b) => a - b);
    return [
      {
        severity: 'low',
        confidence: 'medium',
        message: `Project uses ${values.length.toString()} different raw z-index values (${values.join(', ')}) with no shared scale`,
        recommendation:
          'Consolidate z-index usage onto a small, named scale (e.g. CSS custom properties like --z-modal, --z-dropdown) to avoid stacking-context chaos.',
      },
    ];
  }
}
