import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

interface AccessibilityFinding {
  readonly issue: AuditIssue;
  readonly deduction: number;
}

/**
 * Precomputes newline character offsets for O(log n) index-to-line lookups.
 * Returns a sorted array of character positions where each newline occurs.
 */
function buildLineIndex(content: string): ReadonlyArray<number> {
  const offsets: Array<number> = [];
  let position = content.indexOf('\n');
  while (position !== -1) {
    offsets.push(position);
    position = content.indexOf('\n', position + 1);
  }
  return offsets;
}

/**
 * Returns the 1-based line number for a given character offset using
 * binary search over precomputed newline positions.
 */
function getLineNumber(lineIndex: ReadonlyArray<number>, offset: number): number {
  let low = 0;
  let high = lineIndex.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if ((lineIndex[mid] ?? 0) < offset) {
      low = mid + 1;
    } else {
      high = mid;
    }
  }
  return low + 1;
}

/**
 * Detects `<img>` elements without an `alt` attribute.
 * Handles both single-line and multi-line JSX/HTML `<img>` tags.
 */
function detectImgWithoutAlt(
  content: string,
  filePath: string,
  lineIndex: ReadonlyArray<number>,
): ReadonlyArray<AccessibilityFinding> {
  const findings: Array<AccessibilityFinding> = [];
  const imgRegex = /<img\b([^>]*?)\/?>/gs;
  let match: RegExpExecArray | null;

  while ((match = imgRegex.exec(content)) !== null) {
    const attributes = match[1] ?? '';
    const hasAlt = /(?:^|\s)alt\s*=/.test(attributes);
    if (!hasAlt) {
      const line = getLineNumber(lineIndex, match.index);
      findings.push({
        issue: {
          severity: 'high' as Severity,
          message: '<img> element without alt attribute',
          filePath,
          line,
          snippet: match[0].trim().slice(0, 120),
          recommendation:
            'Add an alt attribute to all <img> elements for screen reader support. ' +
            'Use alt="" for purely decorative images.',
        },
        deduction: 5,
      });
    }
  }

  return findings;
}

/**
 * Detects clickable `<div>` or `<span>` elements that have an `onClick`
 * handler but lack a `role` attribute and keyboard handler (`onKeyDown`,
 * `onKeyUp`, or `onKeyPress`).
 */
function detectClickableNonInteractive(
  content: string,
  filePath: string,
  lineIndex: ReadonlyArray<number>,
): ReadonlyArray<AccessibilityFinding> {
  const findings: Array<AccessibilityFinding> = [];
  const tagRegex = /<(div|span)\b([^>]*?)>/gs;
  let match: RegExpExecArray | null;

  while ((match = tagRegex.exec(content)) !== null) {
    const tagName = match[1] ?? '';
    const attributes = match[2] ?? '';

    if (!/\bonClick\b/.test(attributes)) {
      continue;
    }

    const hasRole = /(?:^|\s)role\s*=/.test(attributes);
    const hasKeyboardHandler = /\b(?:onKeyDown|onKeyUp|onKeyPress)\b/.test(attributes);

    if (!hasRole && !hasKeyboardHandler) {
      const line = getLineNumber(lineIndex, match.index);
      findings.push({
        issue: {
          severity: 'medium' as Severity,
          message: `Clickable <${tagName}> without role or keyboard handler`,
          filePath,
          line,
          snippet: match[0].trim().slice(0, 120),
          recommendation:
            `Add role="button" and an onKeyDown/onKeyUp handler to the <${tagName}>, ` +
            'or replace it with an interactive element like <button>.',
        },
        deduction: 3,
      });
    }
  }

  return findings;
}

/**
 * Detects positive `tabIndex` values (> 0), which disrupt the natural
 * tab order and are considered an accessibility anti-pattern.
 */
function detectPositiveTabIndex(
  content: string,
  filePath: string,
): ReadonlyArray<AccessibilityFinding> {
  const findings: Array<AccessibilityFinding> = [];
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const tabIndexMatch = /\btab[Ii]ndex\s*=\s*(?:\{?\s*(\d+)\s*\}?|["'](\d+)["'])/.exec(line);
    if (tabIndexMatch) {
      const value = Number(tabIndexMatch[1] ?? tabIndexMatch[2]);
      if (value > 0) {
        findings.push({
          issue: {
            severity: 'medium' as Severity,
            message: `Positive tabIndex value (${String(value)})`,
            filePath,
            line: index + 1,
            snippet: line.trim().slice(0, 120),
            recommendation:
              'Avoid positive tabIndex values as they disrupt the natural tab order. ' +
              'Use tabIndex={0} to make an element focusable, or tabIndex={-1} for programmatic focus.',
          },
          deduction: 3,
        });
      }
    }
  }

  return findings;
}

/**
 * Detects anchor elements with onClick but an empty or missing href,
 * which are inaccessible to keyboard users and misuse the anchor element semantics.
 */
function detectAnchorWithoutHref(
  content: string,
  filePath: string,
  lineIndex: ReadonlyArray<number>,
): ReadonlyArray<AccessibilityFinding> {
  const findings: Array<AccessibilityFinding> = [];
  const anchorRegex = /<a\b([^>]*?)>/gs;
  let match: RegExpExecArray | null;

  while ((match = anchorRegex.exec(content)) !== null) {
    const attributes = match[1] ?? '';

    if (!/\bonClick\b/.test(attributes)) {
      continue;
    }

    const hasJsxHrefBinding = /\bhref\s*=\s*\{/.test(attributes);
    const hasQuotedHref =
      /\bhref\s*=\s*["'][^\s"'][^"']*["']/.test(attributes) &&
      !/\bhref\s*=\s*["']\s*#\s*["']/.test(attributes);
    const hasValidHref = hasJsxHrefBinding || hasQuotedHref;

    if (!hasValidHref) {
      const line = getLineNumber(lineIndex, match.index);
      findings.push({
        issue: {
          severity: 'medium' as Severity,
          message: '<a> with onClick but missing or empty href',
          filePath,
          line,
          snippet: match[0].trim().slice(0, 120),
          recommendation:
            'If the element is a navigation link, provide a meaningful href. ' +
            'If it acts as a button, use a <button> element instead.',
        },
        deduction: 3,
      });
    }
  }

  return findings;
}

function detectFormInputWithoutLabel(
  content: string,
  filePath: string,
  lineIndex: ReadonlyArray<number>,
): ReadonlyArray<AccessibilityFinding> {
  const findings: Array<AccessibilityFinding> = [];
  const inputRegex = /<input\b([^>]*?)>/gs;
  let match: RegExpExecArray | null;

  while ((match = inputRegex.exec(content)) !== null) {
    const attributes = match[1] ?? '';
    const inputType = /\btype\s*=\s*["'](\w+)["']/.exec(attributes);
    const type = inputType?.[1] ?? 'text';

    // Skip hidden/submit/button inputs
    if (type === 'hidden' || type === 'submit' || type === 'button') continue;

    const hasLabel = /(?:aria-label|aria-labelledby|id)\s*=/.test(attributes);
    if (!hasLabel) {
      // Check if there's a <label> nearby (rough heuristic: within 200 chars before)
      const contextStart = Math.max(0, match.index - 200);
      const context = content.slice(contextStart, match.index);
      const hasNearbyLabel = /<label\b/.test(context);

      if (!hasNearbyLabel) {
        const line = getLineNumber(lineIndex, match.index);
        findings.push({
          issue: {
            severity: 'medium' as Severity,
            message: `<input type="${type}"> without associated label`,
            filePath,
            line,
            snippet: match[0].trim().slice(0, 120),
            recommendation:
              'Associate inputs with labels using <label> with htmlFor, or add aria-label for screen reader support.',
          },
          deduction: 3,
        });
      }
    }
  }

  return findings;
}

function detectHeadingHierarchy(
  content: string,
  filePath: string,
): ReadonlyArray<AccessibilityFinding> {
  const findings: Array<AccessibilityFinding> = [];
  const headingRegex = /<h([1-6])\b/g;
  const headings: Array<{ readonly level: number; readonly line: number }> = [];
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    let match: RegExpExecArray | null;
    headingRegex.lastIndex = 0;
    while ((match = headingRegex.exec(line)) !== null) {
      headings.push({ level: Number(match[1]), line: index + 1 });
    }
  }

  for (let index = 1; index < headings.length; index++) {
    const current = headings[index];
    const previous = headings[index - 1];
    if (current !== undefined && previous !== undefined && current.level > previous.level + 1) {
      findings.push({
        issue: {
          severity: 'medium' as Severity,
          message: `Heading hierarchy skip: h${previous.level.toString()} to h${current.level.toString()}`,
          filePath,
          line: current.line,
          recommendation:
            'Maintain heading hierarchy (h1 -> h2 -> h3). Skipping heading levels makes content harder to navigate for screen reader users.',
        },
        deduction: 3,
      });
    }
  }

  return findings;
}

function detectMissingFocusStyles(
  content: string,
  filePath: string,
): ReadonlyArray<AccessibilityFinding> {
  const findings: Array<AccessibilityFinding> = [];
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    // Check CSS files for outline:none without replacement
    if (/outline\s*:\s*(?:none|0)\s*;/.test(line)) {
      // Check if there's a replacement focus style nearby
      const contextEnd = Math.min(lines.length, index + 5);
      const nearbyLines = lines.slice(index, contextEnd).join('\n');
      const hasReplacementStyle = /(?:box-shadow|border|outline-offset)/.test(nearbyLines);

      if (!hasReplacementStyle) {
        findings.push({
          issue: {
            severity: 'medium' as Severity,
            message: 'Focus outline removed without replacement',
            filePath,
            line: index + 1,
            snippet: line.trim().slice(0, 120),
            recommendation:
              'Do not remove focus outlines without providing an alternative visible focus indicator (box-shadow, border, etc.).',
          },
          deduction: 3,
        });
      }
    }
  }

  return findings;
}

function analyzeFileForAccessibility(
  content: string,
  file: string,
  projectRoot: string,
): ReadonlyArray<AccessibilityFinding> {
  const relativePath = toRelativePosixPath(file, projectRoot);
  const lineIndex = buildLineIndex(content);

  return [
    ...detectImgWithoutAlt(content, relativePath, lineIndex),
    ...detectClickableNonInteractive(content, relativePath, lineIndex),
    ...detectPositiveTabIndex(content, relativePath),
    ...detectAnchorWithoutHref(content, relativePath, lineIndex),
    ...detectFormInputWithoutLabel(content, relativePath, lineIndex),
    ...detectHeadingHierarchy(content, relativePath),
    ...detectMissingFocusStyles(content, relativePath),
  ];
}

export class AccessibilityAspect implements AuditAspect {
  public readonly id = 'accessibility' as AspectId;
  public readonly name = 'Accessibility (a11y)';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const gitignoreFilter = await createGitignoreFilter(context);
    const sourceExtensions = ['.tsx', '.jsx', '.vue', '.svelte', '.css', '.scss'];
    const sourceFiles = await filterSourceFiles(context, gitignoreFilter, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);

        if (!content) {
          continue;
        }

        const findings = analyzeFileForAccessibility(content, file, context.projectRoot);
        for (const { issue, deduction } of findings) {
          score -= deduction;
          issues.push(issue);
        }
      } catch {
        // Ignore read errors
      }
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${String(issues.length)} accessibility issue(s).`
          : 'No accessibility issues detected.',
      details: `Scanned ${String(sourceFiles.length)} file(s) for accessibility issues (missing alt, labels, heading hierarchy, focus styles, clickable elements, tabIndex, anchors).`,
      issues,
    };
  }
}
