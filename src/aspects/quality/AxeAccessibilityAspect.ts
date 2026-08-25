import path from 'node:path';
import { SyntaxKind, type Node } from 'ts-morph';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { calculateDensityScore } from '../../utils/aspectScoring';
import { disposeSourceFile, getNodeLine, parseSourceFile } from '../../utils/astParser';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';
import { createGitignoreFilter, fileFilters, toRelativePosixPath } from '../../utils/fileFilters';
import { applyPullRequestFilter, isAspectResult } from '../../utils/pullRequestFilter';

// Env-var payloads share the shell command line with the rest of `docker run`
// — cap both fragment count and per-fragment size so a large project can't
// blow past OS argument-length limits.
const maxFragmentsPerRun = 300;
const maxFragmentHtmlLength = 20_000;

interface MarkupFragment {
  readonly id: string;
  readonly html: string;
  readonly filePath: string;
  readonly line: number;
}

// ---------------------------------------------------------------------------
// Markup extraction: .html files, .vue <template> blocks, .jsx/.tsx JSX trees
// ---------------------------------------------------------------------------

const scriptTagPattern = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
// Non-void elements written as JSX self-closing tags (`<Foo />`) aren't valid
// HTML5 — a spec-compliant parser ignores the trailing "/" and keeps the tag
// open, silently swallowing every sibling that follows as its children.
// Rewriting to an explicit open/close pair keeps the DOM shape jsdom builds
// aligned with what the JSX/template actually intended.
const selfClosingTagPattern = /<([A-Za-z][\w.:-]*)((?:[^>"']|"[^"]*"|'[^']*')*?)\/>/g;

function normalizeMarkupForJsdom(rawHtml: string): string {
  return rawHtml
    .replaceAll(scriptTagPattern, '')
    .replaceAll(selfClosingTagPattern, '<$1$2></$1>')
    .replaceAll('className=', 'class=')
    .replaceAll('htmlFor=', 'for=')
    .replaceAll('<>', '<div>')
    .replaceAll('</>', '</div>')
    .slice(0, maxFragmentHtmlLength);
}

async function extractHtmlFragments(
  context: AuditContext,
  file: string,
  relativePath: string,
): Promise<Array<MarkupFragment>> {
  try {
    const content = await context.readFile(file);
    return [
      { id: relativePath, html: normalizeMarkupForJsdom(content), filePath: relativePath, line: 1 },
    ];
  } catch {
    return [];
  }
}

const vueTemplatePattern = /<template[^>]*>([\s\S]*?)<\/template>/i;

async function extractVueFragments(
  context: AuditContext,
  file: string,
  relativePath: string,
): Promise<Array<MarkupFragment>> {
  try {
    const content = await context.readFile(file);
    const match = vueTemplatePattern.exec(content);
    const templateBody = match?.[1];
    if (templateBody === undefined) return [];

    const line = content.slice(0, match?.index ?? 0).split('\n').length;
    return [
      {
        id: relativePath,
        html: normalizeMarkupForJsdom(templateBody),
        filePath: relativePath,
        line,
      },
    ];
  } catch {
    return [];
  }
}

const jsxNodeKinds = new Set<SyntaxKind>([
  SyntaxKind.JsxElement,
  SyntaxKind.JsxSelfClosingElement,
  SyntaxKind.JsxFragment,
]);

/**
 * Collects only the outermost JSX trees in a file — once a JSX root is found,
 * its children are already covered by `.getText()`, so descending further
 * would just re-report the same markup as separate, overlapping fragments.
 */
function collectOutermostJsxNodes(node: Node, results: Array<Node>): void {
  if (jsxNodeKinds.has(node.getKind())) {
    results.push(node);
    return;
  }
  node.forEachChild((child) => {
    collectOutermostJsxNodes(child, results);
  });
}

function extractJsxFragments(content: string, relativePath: string): Array<MarkupFragment> {
  const sourceFile = parseSourceFile(relativePath, content);
  if (!sourceFile) return [];

  try {
    const jsxNodes: Array<Node> = [];
    collectOutermostJsxNodes(sourceFile, jsxNodes);

    return jsxNodes.map((node, index) => ({
      id: `${relativePath}#${index.toString()}`,
      html: normalizeMarkupForJsdom(node.getText()),
      filePath: relativePath,
      line: getNodeLine(node),
    }));
  } finally {
    disposeSourceFile(sourceFile);
  }
}

async function collectMarkupFragments(context: AuditContext): Promise<Array<MarkupFragment>> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const fragments: Array<MarkupFragment> = [];

  for (const file of context.files) {
    if (fragments.length >= maxFragmentsPerRun) break;

    const relativePath = toRelativePosixPath(file, context.projectRoot);
    // The public directory is normally excluded as a static-asset location,
    // but for plain HTML it commonly holds the real, hand-authored entry
    // template rather than build output, so include it here.
    if (gitignoreFilter.ignores(relativePath) || !fileFilters.isSourceFile(file, ['public'])) {
      continue;
    }

    if (relativePath.endsWith('.html')) {
      fragments.push(...(await extractHtmlFragments(context, file, relativePath)));
    } else if (relativePath.endsWith('.vue')) {
      fragments.push(...(await extractVueFragments(context, file, relativePath)));
    } else if (relativePath.endsWith('.jsx') || relativePath.endsWith('.tsx')) {
      try {
        const content = await context.readFile(file);
        fragments.push(...extractJsxFragments(content, relativePath));
      } catch {
        // Ignore read errors
      }
    }
  }

  return fragments.slice(0, maxFragmentsPerRun);
}

// ---------------------------------------------------------------------------
// axe-core result mapping
// ---------------------------------------------------------------------------

interface AxeViolationNode {
  readonly target: ReadonlyArray<string>;
  readonly html: string;
  readonly failureSummary?: string;
}

interface AxeViolation {
  readonly id: string;
  readonly impact: 'minor' | 'moderate' | 'serious' | 'critical' | null;
  readonly description: string;
  readonly help: string;
  readonly helpUrl: string;
  readonly tags: ReadonlyArray<string>;
  readonly nodes: ReadonlyArray<AxeViolationNode>;
}

interface AxeFragmentResult {
  readonly id: string;
  readonly violations?: ReadonlyArray<AxeViolation>;
  readonly error?: string;
}

const impactToSeverity: Readonly<Record<string, Severity>> = {
  critical: 'critical',
  serious: 'high',
  moderate: 'medium',
  minor: 'low',
};

const wcagTagPattern = /^wcag\d/;

function issuesFromViolation(violation: AxeViolation, fragment: MarkupFragment): Array<AuditIssue> {
  const severity = impactToSeverity[violation.impact ?? 'moderate'] ?? 'medium';
  const wcagTags = violation.tags.filter((tag) => wcagTagPattern.test(tag));
  const wcagSuffix = wcagTags.length > 0 ? ` (${wcagTags.join(', ')})` : '';
  const confidence = fragment.filePath.endsWith('.html') ? 'high' : 'medium';

  return violation.nodes.map((node) => ({
    severity,
    confidence,
    message: `axe: ${violation.help}${wcagSuffix} [${violation.id}]`,
    filePath: fragment.filePath,
    line: fragment.line,
    snippet: node.html.trim().slice(0, 160),
    details: node.failureSummary ?? violation.description,
    recommendation: `${violation.description} See ${violation.helpUrl} for details.`,
  }));
}

// ---------------------------------------------------------------------------
// Aspect
// ---------------------------------------------------------------------------

export class AxeAccessibilityAspect implements AuditAspect {
  public readonly id = 'axe-accessibility' as AspectId;
  public readonly name = 'Deep Accessibility (axe-core)';

  private readonly dockerImageName = 'axe-audit:v1.0.0';

  public async run(context: AuditContext): Promise<AspectResult> {
    try {
      const fragments = await collectMarkupFragments(context);

      if (fragments.length === 0) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'No HTML/Vue/JSX markup found to audit with axe-core.',
          details: 'No .html, .vue, or .jsx/.tsx files were found in the project.',
          issues: [],
        };
      }

      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile.axe');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot ?? context.projectRoot;
      const environmentVariables = {
        AXE_FRAGMENTS_JSON: JSON.stringify(
          fragments.map((fragment) => ({ id: fragment.id, html: fragment.html })),
        ),
      };

      const output = runDockerContainer(this.dockerImageName, mountRoot, environmentVariables);
      const results = JSON.parse(output) as ReadonlyArray<AxeFragmentResult>;
      const resultsById = new Map(results.map((result) => [result.id, result]));

      let issues: Array<AuditIssue> = [];
      for (const fragment of fragments) {
        const result = resultsById.get(fragment.id);
        for (const violation of result?.violations ?? []) {
          issues.push(...issuesFromViolation(violation, fragment));
        }
      }

      if (context.isPullRequestMode) {
        const filtered = await applyPullRequestFilter(
          context,
          issues,
          this.id,
          this.name,
          'accessibility',
        );
        if (isAspectResult(filtered)) return filtered;
        issues = [...filtered.issues];
      }

      const score = calculateDensityScore(issues, fragments.length);

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          issues.length > 0
            ? `Found ${issues.length.toString()} axe-core accessibility violation(s).`
            : 'No axe-core accessibility violations detected.',
        details: `Ran axe-core against ${fragments.length.toString()} markup fragment(s) extracted from .html/.vue/.jsx/.tsx files.`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Failed to run axe-core accessibility check.',
        details: `Error: ${(error as Error).message}`,
        issues: [],
      };
    }
  }
}
