import { type LabeledStatement, Node, type SourceFile, SyntaxKind } from 'ts-morph';

import { type Severity } from '../../types';
import { disposeSourceFile, getNodeLine, parseSourceFile } from '../../utils/astParser';

/** One Svelte pattern problem in a component file. */
export interface SvelteFinding {
  readonly severity: Severity;
  readonly message: string;
  /** 1-based line in the component file. */
  readonly line: number;
  readonly recommendation: string;
}

/** A `<script>` or `<style>` block of a component and where it sits in the file. */
interface ComponentBlock {
  readonly tagName: 'script' | 'style';
  readonly attributes: string;
  /** Offset of the block's content (just past the opening tag). */
  readonly contentStart: number;
  /** Offset of the closing tag. */
  readonly contentEnd: number;
  /** Offset just past the closing tag. */
  readonly end: number;
}

/** Elements without a native interaction: a click handler on them needs a keyboard equivalent. */
const nonInteractiveElements = new Set([
  'article',
  'aside',
  'div',
  'footer',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'i',
  'img',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'section',
  'span',
  'td',
  'th',
  'tr',
  'ul',
]);

/** The top-level `<script>` and `<style>` blocks of a component, in source order. */
function componentBlocks(content: string): ReadonlyArray<ComponentBlock> {
  const blocks: Array<ComponentBlock> = [];
  let searchFrom = 0;
  while (searchFrom < content.length) {
    const scriptStart = content.indexOf('<script', searchFrom);
    const styleStart = content.indexOf('<style', searchFrom);
    const candidates = [scriptStart, styleStart].filter((start) => start !== -1);
    if (candidates.length === 0) break;
    const start = Math.min(...candidates);
    const tagName = start === scriptStart ? 'script' : 'style';
    const openEnd = content.indexOf('>', start);
    const closeStart = openEnd === -1 ? -1 : content.indexOf(`</${tagName}`, openEnd);
    if (closeStart === -1) break;
    const closeEnd = content.indexOf('>', closeStart);
    const end = closeEnd === -1 ? content.length : closeEnd + 1;
    blocks.push({
      tagName,
      attributes: content.slice(start + 1 + tagName.length, openEnd),
      contentStart: openEnd + 1,
      contentEnd: closeStart,
      end,
    });
    searchFrom = end;
  }
  return blocks;
}

/** Whether a `<script>` block runs once per module rather than once per component instance. */
function isModuleScript(attributes: string): boolean {
  return /\bcontext\s*=\s*["']module["']|(?:^|\s)module(?:\s|$)/u.test(attributes);
}

/** A text with a range replaced by spaces, keeping newlines so lines stay accurate. */
function blankRange(text: string, start: number, end: number): string {
  return text.slice(0, start) + text.slice(start, end).replaceAll(/[^\n]/gu, ' ') + text.slice(end);
}

/** The instance script's content, padded with newlines so its lines match the component file. */
function instanceScriptSource(
  content: string,
  blocks: ReadonlyArray<ComponentBlock>,
): string | undefined {
  const script = blocks.find(
    (block) => block.tagName === 'script' && !isModuleScript(block.attributes),
  );
  if (script === undefined) return undefined;
  const precedingLines = content.slice(0, script.contentStart).split('\n').length - 1;
  return '\n'.repeat(precedingLines) + content.slice(script.contentStart, script.contentEnd);
}

/** The markup of a component: scripts, styles and HTML comments blanked out. */
function markupOf(content: string, blocks: ReadonlyArray<ComponentBlock>): string {
  let markup = content;
  for (const block of blocks) {
    markup = blankRange(markup, block.contentStart, block.contentEnd);
  }
  return markup.replaceAll(/<!--[\s\S]*?-->/gu, (comment) => comment.replaceAll(/[^\n]/gu, ' '));
}

/** 1-based line of an offset in a text. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === '\n') line += 1;
  }
  return line;
}

function withSourceFile<T>(
  relativePath: string,
  content: string,
  fallback: T,
  analyze: (sourceFile: SourceFile) => T,
): T {
  const sourceFile = parseSourceFile(`${relativePath}.ts`, content);
  if (sourceFile === undefined) return fallback;
  try {
    return analyze(sourceFile);
  } finally {
    disposeSourceFile(sourceFile);
  }
}

/** Whether an identifier is a value reference rather than a property or declaration name. */
function isReference(identifier: Node): boolean {
  const parent = identifier.getParent();
  if (parent === undefined) return false;
  if (Node.isPropertyAccessExpression(parent)) return parent.getNameNode() !== identifier;
  if (
    Node.isPropertyAssignment(parent) ||
    Node.isMethodDeclaration(parent) ||
    Node.isVariableDeclaration(parent) ||
    Node.isParameterDeclaration(parent) ||
    Node.isFunctionDeclaration(parent) ||
    Node.isBindingElement(parent) ||
    Node.isLabeledStatement(parent)
  ) {
    return Node.hasName(parent) && parent.getNameNode() !== identifier;
  }
  return true;
}

/**
 * Whether an identifier is (part of) the target of a plain `=` assignment, which writes it
 * without reading it. Compound assignments (`+=`) and `++` read the value too.
 */
function isPlainAssignmentTarget(identifier: Node): boolean {
  let node: Node = identifier;
  let parent = node.getParent();
  while (
    Node.isShorthandPropertyAssignment(parent) ||
    Node.isPropertyAssignment(parent) ||
    Node.isObjectLiteralExpression(parent) ||
    Node.isArrayLiteralExpression(parent)
  ) {
    node = parent;
    parent = node.getParent();
  }
  return (
    Node.isBinaryExpression(parent) &&
    parent.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
    parent.getLeft() === node
  );
}

/** Identifiers an assignment target writes: a plain name or the names in a destructuring. */
function targetNames(target: Node): ReadonlyArray<string> {
  if (Node.isIdentifier(target)) return [target.getText()];
  if (!Node.isObjectLiteralExpression(target) && !Node.isArrayLiteralExpression(target)) return [];
  return target
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .filter((identifier) => {
      const parent = identifier.getParent();
      return !Node.isPropertyAssignment(parent) || parent.getInitializer() === identifier;
    })
    .map((identifier) => identifier.getText());
}

function isAssignmentOperator(kind: SyntaxKind): boolean {
  return kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment;
}

/** The names a statement assigns directly: `x = …`, `x += …`, `x++` and destructuring. */
function assignedNames(statement: Node): ReadonlySet<string> {
  const names = new Set<string>();
  for (const node of [statement, ...statement.getDescendants()]) {
    if (Node.isBinaryExpression(node) && isAssignmentOperator(node.getOperatorToken().getKind())) {
      for (const name of targetNames(node.getLeft())) names.add(name);
    } else if (
      (Node.isPrefixUnaryExpression(node) || Node.isPostfixUnaryExpression(node)) &&
      Node.isIdentifier(node.getOperand())
    ) {
      names.add(node.getOperand().getText());
    }
  }
  return names;
}

/** The `$:` reactive statements at the top level of an instance script. */
function reactiveStatements(sourceFile: SourceFile): ReadonlyArray<LabeledStatement> {
  return sourceFile
    .getStatements()
    .filter(
      (statement): statement is LabeledStatement =>
        Node.isLabeledStatement(statement) && statement.getLabel().getText() === '$',
    );
}

/**
 * Top-level names whose change can re-run a reactive statement: variables (not functions) and
 * the values reactive statements declare. `$`-prefixed store values count on their own.
 */
function reactiveNames(sourceFile: SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.getVariableStatements()) {
    for (const declaration of statement.getDeclarations()) {
      const initializer = declaration.getInitializer();
      if (Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer)) continue;
      for (const name of targetNames(declaration.getNameNode())) names.add(name);
      for (const element of declaration.getDescendantsOfKind(SyntaxKind.BindingElement)) {
        names.add(element.getName());
      }
    }
  }
  for (const statement of reactiveStatements(sourceFile)) {
    for (const name of assignedNames(statement.getStatement())) names.add(name);
  }
  return names;
}

/**
 * `$:` statements with no reactive dependency, which run once instead of on every change.
 * Svelte only tracks the names a statement references directly (not what a called function
 * reads) and never the names it assigns itself.
 */
function findInertReactiveStatements(sourceFile: SourceFile): Array<SvelteFinding> {
  const reactive = reactiveNames(sourceFile);
  const findings: Array<SvelteFinding> = [];
  for (const labeled of reactiveStatements(sourceFile)) {
    const statement = labeled.getStatement();
    const assigned = assignedNames(statement);
    const referenced = new Set(
      statement
        .getDescendantsOfKind(SyntaxKind.Identifier)
        .filter((identifier) => isReference(identifier) && !isPlainAssignmentTarget(identifier))
        .map((identifier) => identifier.getText()),
    );
    const dependencies = [...referenced].filter(
      (name) => !assigned.has(name) && (reactive.has(name) || name.startsWith('$')),
    );
    if (dependencies.length > 0) continue;
    const firstSelfReferenced = [...referenced].find(
      (name) => assigned.has(name) && reactive.has(name),
    );
    findings.push(
      firstSelfReferenced === undefined
        ? {
            severity: 'medium',
            message:
              'Reactive statement ($:) has no reactive dependency, so it runs only once; values read inside called functions are not tracked',
            line: getNodeLine(labeled),
            recommendation:
              'Reference the values it depends on directly in the statement (pass them as arguments), or move one-off code out of `$:`.',
          }
        : {
            severity: 'medium',
            message: `Reactive statement ($:) reads ${firstSelfReferenced}, which it also assigns, so a change to ${firstSelfReferenced} never re-runs it`,
            line: getNodeLine(labeled),
            recommendation:
              'Derive a new variable instead of reassigning the input (`$: visible = items.filter(...)`), so the statement depends on its source.',
          },
    );
  }
  return findings;
}

/** Whether an `$effect` callback only assigns variables, i.e. computes a derived value. */
function isDerivingEffect(callback: Node | undefined): boolean {
  if (!Node.isArrowFunction(callback) && !Node.isFunctionExpression(callback)) return false;
  const body = callback.getBody();
  const statements = Node.isBlock(body) ? body.getStatements() : [body];
  return (
    statements.length > 0 &&
    statements.every((statement) => {
      const expression = Node.isExpressionStatement(statement)
        ? statement.getExpression()
        : statement;
      return (
        Node.isBinaryExpression(expression) &&
        expression.getOperatorToken().getKind() === SyntaxKind.EqualsToken &&
        Node.isIdentifier(expression.getLeft())
      );
    })
  );
}

/** Svelte 5 `$effect` blocks that only assign state, which `$derived` expresses directly. */
function findDerivingEffects(sourceFile: SourceFile): Array<SvelteFinding> {
  return sourceFile
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter(
      (call) =>
        call.getExpression().getText() === '$effect' && isDerivingEffect(call.getArguments()[0]),
    )
    .map((call) => ({
      severity: 'low',
      message:
        '$effect only assigns state, so the value lags one update behind and re-renders twice',
      line: getNodeLine(call),
      recommendation:
        'Compute the value with `$derived(...)` (or `$derived.by(() => ...)`) instead of assigning it in an effect.',
    }));
}

/** Whether a name is referenced anywhere in a file besides at its declaration. */
function isUsedElsewhere(sourceFile: SourceFile, name: string, declarationName: Node): boolean {
  return sourceFile
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .some((identifier) => identifier !== declarationName && identifier.getText() === name);
}

/**
 * `subscribe()` calls in a component whose unsubscriber is dropped or never used: the
 * subscription outlives the component. The `$store` syntax subscribes and unsubscribes for it.
 */
function findStoreSubscriptionLeaks(sourceFile: SourceFile): Array<SvelteFinding> {
  const findings: Array<SvelteFinding> = [];
  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== 'subscribe') continue;
    const parent = call.getParent();
    const isDropped = Node.isExpressionStatement(parent);
    const isUnused =
      Node.isVariableDeclaration(parent) &&
      Node.isIdentifier(parent.getNameNode()) &&
      !isUsedElsewhere(sourceFile, parent.getName(), parent.getNameNode());
    if (!isDropped && !isUnused) continue;
    findings.push({
      severity: 'medium',
      message: `${callee.getExpression().getText()}.subscribe() in a component is never unsubscribed, so it outlives the component`,
      line: getNodeLine(call),
      recommendation:
        'Read the store with the `$store` syntax, which unsubscribes automatically, or keep the unsubscriber and call it in `onDestroy` (or return it from `onMount`).',
    });
  }
  return findings;
}

function analyzeInstanceScript(relativePath: string, script: string): Array<SvelteFinding> {
  return withSourceFile(relativePath, script, [], (sourceFile) => [
    ...findInertReactiveStatements(sourceFile),
    ...findDerivingEffects(sourceFile),
    ...findStoreSubscriptionLeaks(sourceFile),
  ]);
}

/** The index just past the `>` that ends the tag opening at `start`, skipping quotes and `{…}`. */
function tagEnd(markup: string, start: number): number {
  let braceDepth = 0;
  let quote: string | undefined;
  for (let index = start; index < markup.length; index += 1) {
    const character = markup[index];
    if (quote !== undefined) {
      if (character === quote) quote = undefined;
      continue;
    }
    switch (character) {
      case '"':
      case "'": {
        quote = character;
        break;
      }
      case '{': {
        braceDepth += 1;
        break;
      }
      case '}': {
        braceDepth = Math.max(0, braceDepth - 1);
        break;
      }
      case '>': {
        if (braceDepth === 0) return index + 1;
        break;
      }
      default: {
        break;
      }
    }
  }
  return markup.length;
}

/** An element's opening tag in the markup. */
interface OpeningTag {
  readonly name: string;
  /** The tag's attributes, with `{…}` expression contents left in. */
  readonly attributes: string;
  readonly offset: number;
}

function openingTags(markup: string): ReadonlyArray<OpeningTag> {
  const tags: Array<OpeningTag> = [];
  for (const match of markup.matchAll(/<([a-z][\w-]*)/gu)) {
    const name = match[1] ?? '';
    const end = tagEnd(markup, match.index + match[0].length);
    tags.push({
      name,
      attributes: markup.slice(match.index + match[0].length, end),
      offset: match.index,
    });
  }
  return tags;
}

/**
 * Accessibility problems specific to Svelte's event syntax (`on:click` / `onclick`), which the
 * generic accessibility aspect (written for JSX `onClick`) does not see: click handlers on
 * elements without a keyboard equivalent, `<a>` handlers without `href`, and `autofocus`.
 */
function findAccessibilityProblems(markup: string): Array<SvelteFinding> {
  const findings: Array<SvelteFinding> = [];
  for (const tag of openingTags(markup)) {
    const { attributes, name } = tag;
    const line = lineAt(markup, tag.offset);
    const hasClick = /(?:^|\s)on:?click\b/u.test(attributes);
    const isExempt = /\{\s*\.\.\.|aria-hidden\s*=\s*["']?true/u.test(attributes);
    if (
      hasClick &&
      !isExempt &&
      nonInteractiveElements.has(name) &&
      !/(?:^|\s)on:?key(?:down|up|press)\b/u.test(attributes)
    ) {
      findings.push({
        severity: 'medium',
        message: `<${name}> has a click handler but no keyboard handler, so keyboard users cannot activate it`,
        line,
        recommendation: `Use a <button> instead, or add role="button", tabindex="0" and an on:keydown/onkeydown handler to the <${name}>.`,
      });
    }
    if (hasClick && !isExempt && name === 'a' && !/(?:^|\s)href\s*=/u.test(attributes)) {
      findings.push({
        severity: 'medium',
        message:
          '<a> has a click handler but no href, so it is not focusable or announced as a link',
        line,
        recommendation:
          'Use a <button> for actions, or give the link a real `href` for navigation.',
      });
    }
    if (/(?:^|\s)autofocus\b/u.test(attributes)) {
      findings.push({
        severity: 'low',
        message: `autofocus on <${name}> moves focus unexpectedly for keyboard and screen reader users`,
        line,
        recommendation:
          'Remove `autofocus`; move focus programmatically only in response to a user action, such as opening a dialog.',
      });
    }
  }
  return findings;
}

/**
 * Svelte pitfalls in one component file: `$:` reactive statements that never re-run, `$effect`
 * blocks that should be `$derived`, store subscriptions that are never unsubscribed, and
 * accessibility problems in Svelte event handlers.
 */
export function analyzeSvelteFile(
  relativePath: string,
  content: string,
): ReadonlyArray<SvelteFinding> {
  const blocks = componentBlocks(content);
  const script = instanceScriptSource(content, blocks);
  const scriptFindings = script === undefined ? [] : analyzeInstanceScript(relativePath, script);
  return [...scriptFindings, ...findAccessibilityProblems(markupOf(content, blocks))].toSorted(
    (left, right) => left.line - right.line,
  );
}
