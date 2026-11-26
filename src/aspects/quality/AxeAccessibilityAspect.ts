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

// Fragments are sent to the Docker container over stdin (not an `-e` value or
// CLI argument, both of which are subject to OS argument-length limits), in
// batches of this size so any one `docker run` invocation stays fast and its
// jsdom/axe-core process footprint stays bounded — never to drop input.
const fragmentBatchSize = 200;

interface MarkupFragment {
  readonly id: string;
  readonly html: string;
  readonly filePath: string;
  readonly line: number;
  // A genuine .html file is a real page and gets the full page-level
  // ruleset; a component/template snippet is wrapped in a synthetic
  // document, so page-level rules (title, lang, landmarks, ...) are
  // meaningless for it and would otherwise fire on every single fragment.
  readonly isFullDocument: boolean;
}

// ---------------------------------------------------------------------------
// Markup extraction: .html files, .vue <template> blocks, .jsx/.tsx JSX trees
// ---------------------------------------------------------------------------

const scriptTagPattern = /<script\b[^>]*>[\s\S]*?<\/script>/gi;
// Non-void elements written as JSX self-closing tags (`<Foo />`) aren't valid
// HTML5 — a spec-compliant parser ignores the trailing "/" and keeps the tag
// open, silently swallowing every sibling that follows as its children.
// Rewriting to an explicit open/close pair keeps the DOM shape jsdom builds
// aligned with what the JSX/template actually intended. Attributes must start with whitespace,
// so the tag name and the attributes cannot trade characters (that overlap backtracked
// quadratically on a long tag name without "/>").
// eslint-disable-next-line sonarjs/regex-complexity -- 21 of 20, the extra point is that whitespace guard
const selfClosingTagPattern = /<([A-Za-z][\w.:-]*)((?:\s(?:[^>"']|"[^"]*"|'[^']*')*?)?)\/>/g;

function normalizeMarkupForJsdom(rawHtml: string): string {
  return rawHtml
    .replaceAll(scriptTagPattern, '')
    .replaceAll(selfClosingTagPattern, '<$1$2></$1>')
    .replaceAll('className=', 'class=')
    .replaceAll('htmlFor=', 'for=')
    .replaceAll('<>', '<div>')
    .replaceAll('</>', '</div>');
}

async function extractHtmlFragments(
  context: AuditContext,
  file: string,
  relativePath: string,
): Promise<Array<MarkupFragment>> {
  try {
    const content = await context.readFile(file);
    return [
      {
        id: relativePath,
        html: normalizeMarkupForJsdom(content),
        filePath: relativePath,
        line: 1,
        isFullDocument: true,
      },
    ];
  } catch {
    return [];
  }
}

const templateTagPattern = /<template\b[^>]*>|<\/template\s*>/gi;

interface RootTemplateBody {
  readonly body: string;
  readonly openTagIndex: number;
}

/**
 * Finds the SFC's root `<template>` block by tracking tag depth rather than
 * matching to the first `</template>` — Vue routinely nests `<template>`
 * itself (`v-if`/`v-else`/named-slot grouping tags render no element of
 * their own), and a non-nesting match would stop at the first nested close
 * tag, silently dropping everything the root template renders after it.
 */
function extractRootTemplateBody(content: string): RootTemplateBody | undefined {
  let depth = 0;
  let openTagIndex: number | undefined;
  let bodyStart: number | undefined;

  for (const match of content.matchAll(templateTagPattern)) {
    if (match[0].startsWith('</')) {
      depth -= 1;
      if (depth === 0 && bodyStart !== undefined && openTagIndex !== undefined) {
        return { body: content.slice(bodyStart, match.index), openTagIndex };
      }
    } else {
      if (depth === 0) {
        openTagIndex = match.index;
        bodyStart = match.index + match[0].length;
      }
      depth += 1;
    }
  }

  return undefined;
}

async function extractVueFragments(
  context: AuditContext,
  file: string,
  relativePath: string,
): Promise<Array<MarkupFragment>> {
  try {
    const content = await context.readFile(file);
    const rootTemplate = extractRootTemplateBody(content);
    if (!rootTemplate) return [];

    const line = content.slice(0, rootTemplate.openTagIndex).split('\n').length;
    return [
      {
        id: relativePath,
        html: normalizeMarkupForJsdom(rootTemplate.body),
        filePath: relativePath,
        line,
        isFullDocument: false,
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
      isFullDocument: false,
    }));
  } finally {
    disposeSourceFile(sourceFile);
  }
}

async function collectMarkupFragments(context: AuditContext): Promise<Array<MarkupFragment>> {
  const gitignoreFilter = await createGitignoreFilter(context);
  const fragments: Array<MarkupFragment> = [];

  for (const file of context.files) {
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

  return fragments;
}

function chunkFragments(
  fragments: ReadonlyArray<MarkupFragment>,
  size: number,
): Array<ReadonlyArray<MarkupFragment>> {
  const batches: Array<ReadonlyArray<MarkupFragment>> = [];
  for (let index = 0; index < fragments.length; index += size) {
    batches.push(fragments.slice(index, index + size));
  }
  return batches;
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
  const confidence = fragment.isFullDocument ? 'high' : 'medium';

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
      const resultsById = new Map<string, AxeFragmentResult>();

      // One `docker run` per batch (via stdin, not an `-e`/CLI argument) keeps
      // both the payload size and each container's jsdom/axe-core footprint
      // bounded, without ever dropping fragments the way a hard cap would.
      for (const batch of chunkFragments(fragments, fragmentBatchSize)) {
        const stdinPayload = JSON.stringify(
          batch.map((fragment) => ({
            id: fragment.id,
            html: fragment.html,
            isFullDocument: fragment.isFullDocument,
          })),
        );
        const output = runDockerContainer(
          this.dockerImageName,
          mountRoot,
          {},
          {
            stdinInput: stdinPayload,
          },
        );
        const batchResults = JSON.parse(output) as ReadonlyArray<AxeFragmentResult>;
        for (const result of batchResults) {
          resultsById.set(result.id, result);
        }
      }

      let issues: Array<AuditIssue> = [];
      for (const fragment of fragments) {
        const result = resultsById.get(fragment.id);
        // A missing result or a per-fragment jsdom/axe failure must never be
        // read as "no violations" — that would silently report a fragment
        // that was never actually checked as clean.
        if (result === undefined || result.error !== undefined) {
          issues.push({
            severity: 'medium',
            message: `axe-core could not evaluate this fragment: ${result?.error ?? 'no result returned from the audit container'}`,
            filePath: fragment.filePath,
            line: fragment.line,
            isExecutionFailure: true,
          });
          continue;
        }
        for (const violation of result.violations ?? []) {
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
