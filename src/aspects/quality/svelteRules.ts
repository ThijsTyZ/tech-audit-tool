import {
  type BinaryExpression,
  type LabeledStatement,
  Node,
  type SourceFile,
  SyntaxKind,
  VariableDeclarationKind,
} from 'ts-morph';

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

function isWhitespace(character: string | undefined): boolean {
  return character !== undefined && [' ', '\n', '\t', '\r'].includes(character);
}

/** The index just past the JavaScript string (or template literal) opening at `start`. */
function scriptStringEnd(text: string, start: number): number {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === '\\') {
      index += 2;
    } else if (text[index] === quote) {
      return index + 1;
    } else {
      index += 1;
    }
  }
  return text.length;
}

/**
 * Whether the `/` at `index` starts a regular expression literal rather than a division: it
 * does unless it follows a value (a name, number, `)` or `]`).
 */
function isRegexStart(text: string, index: number): boolean {
  let previous = index - 1;
  while (previous >= 0 && isWhitespace(text[previous])) previous -= 1;
  return previous < 0 || !/[\w$)\]}]/u.test(text[previous] ?? '');
}

/** The index just past the regular expression literal opening at `start` (or its line's end). */
function regexEnd(text: string, start: number): number {
  let isInClass = false;
  let index = start + 1;
  while (index < text.length) {
    const character = text[index];
    if (character === '\\') {
      index += 2;
      continue;
    }
    if (character === '\n') return index;
    if (character === '[') isInClass = true;
    if (character === ']') isInClass = false;
    if (character === '/' && !isInClass) return index + 1;
    index += 1;
  }
  return text.length;
}

/** The index just past a `//` or `/*` comment, or a regex literal, starting at `start`. */
function slashTokenEnd(text: string, start: number): number | undefined {
  const next = text[start + 1];
  if (next === '/') {
    const newline = text.indexOf('\n', start);
    return newline === -1 ? text.length : newline;
  }
  if (next === '*') {
    const close = text.indexOf('*/', start + 2);
    return close === -1 ? text.length : close + 2;
  }
  return isRegexStart(text, start) ? regexEnd(text, start) : undefined;
}

/**
 * The index just past the `}` that closes the `{` at `start`, skipping strings, comments and
 * regular expression literals inside it.
 */
function expressionEnd(text: string, start: number): number {
  let depth = 0;
  let index = start;
  while (index < text.length) {
    const character = text[index];
    if (character !== undefined && ['"', "'", '`'].includes(character)) {
      index = scriptStringEnd(text, index);
      continue;
    }
    const slashEnd = character === '/' ? slashTokenEnd(text, index) : undefined;
    if (slashEnd !== undefined) {
      index = slashEnd;
      continue;
    }
    if (character === '{') depth += 1;
    if (character === '}') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return text.length;
}

/** The index just past a quoted attribute value opening at `start`, which may hold `{…}`. */
function quotedValueEnd(text: string, start: number): number {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === '{') {
      index = expressionEnd(text, index);
    } else if (text[index] === quote) {
      return index + 1;
    } else {
      index += 1;
    }
  }
  return text.length;
}

/** The index just past an attribute value starting at `start`: quoted, `{…}` or unquoted. */
function attributeValueEnd(text: string, start: number): number {
  const character = text[start];
  if (character === '"' || character === "'") return quotedValueEnd(text, start);
  if (character === '{') return expressionEnd(text, start);
  let index = start;
  while (index < text.length && !isWhitespace(text[index]) && text[index] !== '>') index += 1;
  return index;
}

/** One top-level attribute of an opening tag. */
interface Attribute {
  /** The name without event modifiers (`on:click` for `on:click|preventDefault`). */
  readonly name: string;
  /** The value as written (quotes or braces included), when the attribute has one. */
  readonly value?: string;
  readonly isSpread: boolean;
}

/** An element's opening tag in the markup. */
interface OpeningTag {
  readonly name: string;
  readonly attributes: ReadonlyArray<Attribute>;
  readonly offset: number;
  /** Offset just past the tag's closing `>`. */
  readonly end: number;
}

/** The attribute that starts at `start` and the index just past it. */
function readAttribute(
  markup: string,
  start: number,
): { readonly attribute: Attribute; readonly end: number } {
  if (markup[start] === '{') {
    const end = expressionEnd(markup, start);
    const inner = markup.slice(start + 1, end - 1).trim();
    return inner.startsWith('...')
      ? { attribute: { name: '', isSpread: true }, end }
      : { attribute: { name: inner, isSpread: false }, end };
  }
  let index = start;
  while (index < markup.length && !/[\s=>/{]/u.test(markup[index] ?? '')) index += 1;
  const name = (markup.slice(start, index).split('|', 1)[0] ?? '').toLowerCase();
  let valueStart = index;
  while (isWhitespace(markup[valueStart])) valueStart += 1;
  if (markup[valueStart] !== '=') return { attribute: { name, isSpread: false }, end: index };
  valueStart += 1;
  while (isWhitespace(markup[valueStart])) valueStart += 1;
  const end = attributeValueEnd(markup, valueStart);
  return { attribute: { name, value: markup.slice(valueStart, end), isSpread: false }, end };
}

/** The opening tag whose name ends at `nameEnd`: its top-level attributes and end. */
function readOpeningTag(
  markup: string,
  nameEnd: number,
): { readonly attributes: ReadonlyArray<Attribute>; readonly end: number } {
  const attributes: Array<Attribute> = [];
  let index = nameEnd;
  while (index < markup.length) {
    const character = markup[index];
    if (character === '>') return { attributes, end: index + 1 };
    if (isWhitespace(character) || character === '/') {
      index += 1;
      continue;
    }
    const { attribute, end } = readAttribute(markup, index);
    attributes.push(attribute);
    index = Math.max(end, index + 1);
  }
  return { attributes, end: markup.length };
}

/** A `<script>` or `<style>` block of a component and where it sits in the file. */
interface ComponentBlock {
  readonly tagName: 'script' | 'style';
  readonly attributes: ReadonlyArray<Attribute>;
  /** Offset of the block's content (just past the opening tag). */
  readonly contentStart: number;
  /** Offset of the closing tag. */
  readonly contentEnd: number;
  /** Offset just past the closing tag. */
  readonly end: number;
  /** Whether the block is not nested in an element. */
  readonly isTopLevel: boolean;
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

/** The index just past a markup `{…}` expression or block tag (`{#if}`, `{/if}`) at `start`. */
function markupExpressionEnd(markup: string, start: number): number {
  if (markup[start + 1] !== '/') return expressionEnd(markup, start);
  const close = markup.indexOf('}', start);
  return close === -1 ? markup.length : close + 1;
}

/** Elements that never have content or a closing tag, so they do not nest. */
const voidElements: ReadonlySet<string> = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
]);

/** The index of the closing tag of a raw-text element (`</script>`, `</style>`) from `start`. */
function closingTagStart(content: string, tagName: string, start: number): number {
  let searchFrom = start;
  for (;;) {
    const candidate = content.indexOf(`</${tagName}`, searchFrom);
    if (candidate === -1) return -1;
    const next = content[candidate + 2 + tagName.length];
    if (next === '>' || isWhitespace(next)) return candidate;
    searchFrom = candidate + 1;
  }
}

/** The index just past the tag name starting at `start`: letters, digits, `-` and `:`. */
function tagNameEnd(content: string, start: number): number {
  let index = start;
  while (index < content.length && /[\w:-]/u.test(content[index] ?? '')) index += 1;
  return index;
}

/** An element's opening tag read during the block scan. */
interface ScannedElement {
  /** The `<script>` or `<style>` block it opens, if any. */
  readonly block?: ComponentBlock;
  /** Whether it opens an element that needs a closing tag (and so nests what follows). */
  readonly isOpen: boolean;
  /** Offset to continue scanning from. */
  readonly end: number;
}

/** The element whose opening tag starts at `start`, with its raw content when it is a block. */
function scanElement(content: string, start: number, depth: number): ScannedElement | undefined {
  const nameEnd = tagNameEnd(content, start + 1);
  const name = content.slice(start + 1, nameEnd).toLowerCase();
  const { attributes, end: openEnd } = readOpeningTag(content, nameEnd);
  if (name !== 'script' && name !== 'style') {
    const isSelfClosing = content[openEnd - 2] === '/' || voidElements.has(name);
    return { isOpen: !isSelfClosing, end: openEnd };
  }
  const closeStart = closingTagStart(content, name, openEnd);
  if (closeStart === -1) return undefined;
  const closeEnd = content.indexOf('>', closeStart);
  const end = closeEnd === -1 ? content.length : closeEnd + 1;
  const block: ComponentBlock = {
    tagName: name,
    attributes,
    contentStart: openEnd,
    contentEnd: closeStart,
    end,
    isTopLevel: depth === 0,
  };
  return { block, isOpen: false, end };
}

/** The index just past the HTML comment (`<!-- -->`) starting at `start`. */
function htmlCommentEnd(content: string, start: number): number {
  const commentEnd = content.indexOf('-->', start + 4);
  return commentEnd === -1 ? content.length : commentEnd + 3;
}

/** A range of offsets in a file. */
interface TextRange {
  readonly start: number;
  readonly end: number;
}

/** The blocks and HTML comments of a component, found by one markup-aware scan. */
interface ComponentStructure {
  readonly blocks: ReadonlyArray<ComponentBlock>;
  readonly comments: ReadonlyArray<TextRange>;
}

/**
 * The `<script>` and `<style>` blocks of a component, in source order, found by scanning the
 * markup: text in HTML comments, `{…}` expressions and quoted attribute values is skipped, and
 * tag names must match exactly (`<script-widget>` is not a script). A block is top-level when
 * it is not nested in an element (such as a JSON-LD script in `<svelte:head>`). Comment
 * delimiters inside attribute values or expressions do not start a comment.
 */
function componentStructure(content: string): ComponentStructure {
  const blocks: Array<ComponentBlock> = [];
  const comments: Array<TextRange> = [];
  let depth = 0;
  let index = 0;
  while (index < content.length) {
    const character = content[index];
    const next = content[index + 1] ?? '';
    if (content.startsWith('<!--', index)) {
      const end = htmlCommentEnd(content, index);
      comments.push({ start: index, end });
      index = end;
    } else if (character === '{') {
      index = markupExpressionEnd(content, index);
    } else if (character === '<' && next === '/') {
      const closeEnd = content.indexOf('>', index);
      depth = Math.max(0, depth - 1);
      index = closeEnd === -1 ? content.length : closeEnd + 1;
    } else if (character === '<' && /[a-z]/iu.test(next)) {
      const element = scanElement(content, index, depth);
      if (element === undefined) break;
      if (element.block !== undefined) blocks.push(element.block);
      if (element.isOpen) depth += 1;
      index = element.end;
    } else {
      index += 1;
    }
  }
  return { blocks, comments };
}

/** Whether a `<script>` block runs once per module rather than once per component instance. */
function isModuleScript(attributes: ReadonlyArray<Attribute>): boolean {
  return attributes.some(
    (attribute) =>
      attribute.name === 'module' ||
      (attribute.name === 'context' && attribute.value?.replaceAll(/["'\s]/gu, '') === 'module'),
  );
}

/** A text with a range replaced by spaces, keeping newlines so lines stay accurate. */
function blankRange(text: string, start: number, end: number): string {
  const blanked = text.slice(start, end).replaceAll(/[^\n]/gu, (match) => ' '.repeat(match.length));
  return text.slice(0, start) + blanked + text.slice(end);
}

/** The instance script's content, padded with newlines so its lines match the component file. */
function instanceScriptSource(
  content: string,
  blocks: ReadonlyArray<ComponentBlock>,
): string | undefined {
  const script = blocks.find(
    (block) => block.tagName === 'script' && block.isTopLevel && !isModuleScript(block.attributes),
  );
  if (script === undefined) return undefined;
  const precedingLines = content.slice(0, script.contentStart).split('\n').length - 1;
  return '\n'.repeat(precedingLines) + content.slice(script.contentStart, script.contentEnd);
}

/** The markup of a component: scripts, styles and HTML comments blanked out. */
function markupOf(content: string, structure: ComponentStructure): string {
  let markup = content;
  for (const block of structure.blocks) {
    markup = blankRange(markup, block.contentStart, block.contentEnd);
  }
  for (const comment of structure.comments) {
    markup = blankRange(markup, comment.start, comment.end);
  }
  return markup;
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

/** The names a declaration name binds: an identifier or the names in a binding pattern. */
function boundNames(nameNode: Node): ReadonlyArray<string> {
  if (Node.isIdentifier(nameNode)) return [nameNode.getText()];
  return nameNode
    .getDescendantsOfKind(SyntaxKind.BindingElement)
    .map((element) => element.getNameNode())
    .filter((name) => Node.isIdentifier(name))
    .map((name) => name.getText());
}

/** The names a scope node declares itself: parameters, block variables and loop variables. */
function scopeDeclaredNames(scope: Node): ReadonlyArray<string> {
  if (
    Node.isArrowFunction(scope) ||
    Node.isFunctionExpression(scope) ||
    Node.isFunctionDeclaration(scope) ||
    Node.isMethodDeclaration(scope)
  ) {
    return scope.getParameters().flatMap((parameter) => boundNames(parameter.getNameNode()));
  }
  if (
    Node.isSourceFile(scope) ||
    Node.isBlock(scope) ||
    Node.isCaseClause(scope) ||
    Node.isDefaultClause(scope)
  ) {
    return scope.getStatements().flatMap((statement) => {
      if (Node.isVariableStatement(statement)) {
        return statement
          .getDeclarations()
          .flatMap((declaration) => boundNames(declaration.getNameNode()));
      }
      return Node.isFunctionDeclaration(statement) ? [statement.getName() ?? ''] : [];
    });
  }
  if (Node.isForStatement(scope) || Node.isForOfStatement(scope) || Node.isForInStatement(scope)) {
    const initializer = scope.getInitializer();
    return Node.isVariableDeclarationList(initializer)
      ? initializer
          .getDeclarations()
          .flatMap((declaration) => boundNames(declaration.getNameNode()))
      : [];
  }
  if (Node.isCatchClause(scope)) {
    const variable = scope.getVariableDeclaration();
    return variable === undefined ? [] : boundNames(variable.getNameNode());
  }
  return [];
}

/**
 * Whether an identifier refers to a declaration nested between it and `root` (a callback
 * parameter or a block variable), rather than to a top-level name of the script.
 */
function isShadowed(identifier: Node, root: Node): boolean {
  const name = identifier.getText();
  let scope = identifier.getParent();
  while (scope !== undefined && scope !== root) {
    if (scopeDeclaredNames(scope).includes(name)) return true;
    scope = scope.getParent();
  }
  return false;
}

/**
 * Whether an identifier sits in a type (`as typeof count`, a type argument), which does not
 * read the value at runtime. A class `extends` expression is a runtime reference.
 */
function isInTypePosition(identifier: Node, root: Node): boolean {
  let node = identifier.getParent();
  while (node !== undefined && node !== root) {
    if (Node.isExpressionWithTypeArguments(node)) {
      const clause = node.getParent();
      const owner = clause.getParent();
      const isClassExtends =
        Node.isHeritageClause(clause) &&
        clause.getToken() === SyntaxKind.ExtendsKeyword &&
        (Node.isClassDeclaration(owner) || Node.isClassExpression(owner));
      return !isClassExtends;
    }
    if (Node.isTypeNode(node)) return true;
    node = node.getParent();
  }
  return false;
}

/** Whether an identifier reads a name declared at `root`'s level (not one shadowed below it). */
function isUnshadowedReference(identifier: Node, root: Node): boolean {
  return (
    isReference(identifier) && !isInTypePosition(identifier, root) && !isShadowed(identifier, root)
  );
}

function isPlainAssignment(node: Node | undefined): node is BinaryExpression {
  return (
    Node.isBinaryExpression(node) && node.getOperatorToken().getKind() === SyntaxKind.EqualsToken
  );
}

/** Whether `node` sits in a target position of `parent`, a part of a destructuring pattern. */
function isDestructuringTargetPosition(node: Node, parent: Node): boolean {
  if (Node.isShorthandPropertyAssignment(parent)) return parent.getNameNode() === node;
  if (Node.isPropertyAssignment(parent)) return parent.getNameNode() !== node;
  if (isPlainAssignment(parent)) {
    const owner = parent.getParent();
    return (
      parent.getLeft() === node &&
      (Node.isArrayLiteralExpression(owner) || Node.isPropertyAssignment(owner))
    );
  }
  return (
    Node.isObjectLiteralExpression(parent) ||
    Node.isArrayLiteralExpression(parent) ||
    Node.isSpreadElement(parent) ||
    Node.isSpreadAssignment(parent)
  );
}

/**
 * The outermost node an identifier is a destructuring target within: the identifier itself, or
 * the object or array literal around it when it sits in a target position. An identifier in a
 * default value (`{ value = fallback }`, `[label = fallback]`) or a property key is read, not
 * written, so its walk stops at itself.
 */
function destructuringTop(identifier: Node): Node {
  let node: Node = identifier;
  let parent = node.getParent();
  while (parent !== undefined && isDestructuringTargetPosition(node, parent)) {
    node = parent;
    parent = node.getParent();
  }
  return node;
}

/** Whether `node` is the left side of a plain `=` assignment. */
function isLeftOfPlainAssignment(node: Node): boolean {
  const parent = node.getParent();
  return isPlainAssignment(parent) && parent.getLeft() === node;
}

/**
 * Whether an identifier is (part of) the target of a plain `=` assignment, which writes it
 * without reading it. Compound assignments (`+=`) and `++` read the value too, and so do
 * destructuring defaults.
 */
function isPlainAssignmentTarget(identifier: Node): boolean {
  return (
    isLeftOfPlainAssignment(identifier) || isLeftOfPlainAssignment(destructuringTop(identifier))
  );
}

/** Identifiers an assignment target writes: a plain name or the names in a destructuring. */
function targetIdentifiers(target: Node): ReadonlyArray<Node> {
  if (Node.isIdentifier(target)) return [target];
  if (!Node.isObjectLiteralExpression(target) && !Node.isArrayLiteralExpression(target)) return [];
  return target
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .filter((identifier) => destructuringTop(identifier) === target);
}

function isAssignmentOperator(kind: SyntaxKind): boolean {
  return kind >= SyntaxKind.FirstAssignment && kind <= SyntaxKind.LastAssignment;
}

function isIncrementOrDecrement(operator: SyntaxKind): boolean {
  return operator === SyntaxKind.PlusPlusToken || operator === SyntaxKind.MinusMinusToken;
}

function isLogicalOperator(kind: SyntaxKind): boolean {
  return [
    SyntaxKind.AmpersandAmpersandToken,
    SyntaxKind.BarBarToken,
    SyntaxKind.QuestionQuestionToken,
  ].includes(kind);
}

/**
 * Whether `node` runs every time `root` runs: it is not inside a branch, a loop, a `case`, a
 * `catch`, a function or the right side of a logical operator below `root`.
 */
function isUnconditional(node: Node, root: Node): boolean {
  let ancestor = node.getParent();
  while (ancestor !== undefined && ancestor !== root) {
    if (
      Node.isIfStatement(ancestor) ||
      Node.isConditionalExpression(ancestor) ||
      Node.isIterationStatement(ancestor) ||
      Node.isCaseClause(ancestor) ||
      Node.isDefaultClause(ancestor) ||
      Node.isCatchClause(ancestor) ||
      Node.isFunctionLikeDeclaration(ancestor) ||
      (Node.isBinaryExpression(ancestor) &&
        isLogicalOperator(ancestor.getOperatorToken().getKind()))
    ) {
      return false;
    }
    ancestor = ancestor.getParent();
  }
  return true;
}

/**
 * The top-level names a statement assigns directly (`x = …`, `x += …`, `x++` and
 * destructuring), each with the end offset of the first assignment that always writes it. A
 * name only assigned conditionally (in an `if`, a loop or after `&&`) maps to infinity, since a
 * later read may still see the input. A write to a name shadowed below `root` (a callback
 * parameter) does not count.
 */
function firstAssignmentEnds(statement: Node, root: Node): ReadonlyMap<string, number> {
  const ends = new Map<string, number>();
  const record = (targets: ReadonlyArray<Node>, assignment: Node): void => {
    for (const identifier of targets) {
      const name = identifier.getText();
      if (isShadowed(identifier, root)) continue;
      const end = isUnconditional(assignment, root)
        ? assignment.getEnd()
        : Number.POSITIVE_INFINITY;
      ends.set(name, Math.min(ends.get(name) ?? Number.POSITIVE_INFINITY, end));
    }
  };
  for (const node of [statement, ...statement.getDescendants()]) {
    if (Node.isBinaryExpression(node) && isAssignmentOperator(node.getOperatorToken().getKind())) {
      record(targetIdentifiers(node.getLeft()), node);
    } else if (
      (Node.isPrefixUnaryExpression(node) || Node.isPostfixUnaryExpression(node)) &&
      isIncrementOrDecrement(node.getOperatorToken()) &&
      Node.isIdentifier(node.getOperand())
    ) {
      record([node.getOperand()], node);
    }
  }
  return ends;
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
 * Top-level names whose change can re-run a reactive statement: variables (except constant
 * functions, which never change) and the values reactive statements declare. A `let` holding a
 * function, such as a function prop, can be replaced and counts. `$`-prefixed store values
 * count on their own.
 */
function reactiveNames(sourceFile: SourceFile): ReadonlySet<string> {
  const names = new Set<string>();
  for (const statement of sourceFile.getVariableStatements()) {
    const isConstant = statement.getDeclarationKind() === VariableDeclarationKind.Const;
    for (const declaration of statement.getDeclarations()) {
      const initializer = declaration.getInitializer();
      const isFunction =
        Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer);
      if (isConstant && isFunction) continue;
      for (const name of boundNames(declaration.getNameNode())) names.add(name);
    }
  }
  for (const statement of reactiveStatements(sourceFile)) {
    for (const name of firstAssignmentEnds(statement.getStatement(), statement).keys()) {
      names.add(name);
    }
  }
  return names;
}

/**
 * `$:` statements that do not re-run when they should: those with no reactive dependency, which
 * run once, and those that reassign a value they read as input, which a change to that input
 * never re-runs. Svelte only tracks the names a statement references directly (not what a
 * called function reads) and never the names it assigns itself. A read after the statement
 * first assigned the name (`total = 0; total += x`) uses its own result, not an input.
 */
function findInertReactiveStatements(sourceFile: SourceFile): Array<SvelteFinding> {
  const reactive = reactiveNames(sourceFile);
  const findings: Array<SvelteFinding> = [];
  for (const labeled of reactiveStatements(sourceFile)) {
    const statement = labeled.getStatement();
    const assignmentEnds = firstAssignmentEnds(statement, labeled);
    const references = statement
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .filter(
        (identifier) =>
          isUnshadowedReference(identifier, labeled) && !isPlainAssignmentTarget(identifier),
      );
    const dependencies = references.filter((identifier) => {
      const name = identifier.getText();
      return !assignmentEnds.has(name) && (reactive.has(name) || name.startsWith('$'));
    });
    const reassignedInput = references.find((identifier) => {
      const firstAssignmentEnd = assignmentEnds.get(identifier.getText());
      return (
        firstAssignmentEnd !== undefined &&
        reactive.has(identifier.getText()) &&
        identifier.getStart() < firstAssignmentEnd
      );
    });
    if (reassignedInput !== undefined) {
      const name = reassignedInput.getText();
      findings.push({
        severity: 'medium',
        message: `Reactive statement ($:) reads ${name}, which it also assigns, so a change to ${name} never re-runs it`,
        line: getNodeLine(labeled),
        recommendation:
          'Derive a new variable instead of reassigning the input (`$: visible = items.filter(...)`), so the statement depends on its source.',
      });
    } else if (dependencies.length === 0) {
      findings.push({
        severity: 'medium',
        message:
          'Reactive statement ($:) has no reactive dependency, so it runs only once; values read inside called functions are not tracked',
        line: getNodeLine(labeled),
        recommendation:
          'Reference the values it depends on directly in the statement (pass them as arguments), or move one-off code out of `$:`.',
      });
    }
  }
  return findings;
}

/**
 * Whether an assigned value is a plain derivation: no call, `new`, `await` or nested
 * assignment, so it cannot need an effect's timing (such as a DOM measurement after an update)
 * or have side effects.
 */
function isPlainDerivation(value: Node): boolean {
  return [value, ...value.getDescendants()].every(
    (node) =>
      !Node.isCallExpression(node) &&
      !Node.isNewExpression(node) &&
      !Node.isAwaitExpression(node) &&
      !Node.isTaggedTemplateExpression(node) &&
      !(Node.isBinaryExpression(node) && isAssignmentOperator(node.getOperatorToken().getKind())) &&
      !(
        (Node.isPrefixUnaryExpression(node) || Node.isPostfixUnaryExpression(node)) &&
        isIncrementOrDecrement(node.getOperatorToken())
      ),
  );
}

/** Whether an `$effect` callback only assigns plain derivations to variables. */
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
        Node.isIdentifier(expression.getLeft()) &&
        isPlainDerivation(expression.getRight())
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

/** The nearest scope around `node` that declares `name`, or the whole script. */
function declaringScope(node: Node, name: string): Node {
  let scope = node.getParent();
  while (scope !== undefined) {
    if (scopeDeclaredNames(scope).includes(name)) return scope;
    scope = scope.getParent();
  }
  return node.getSourceFile();
}

/**
 * Whether a variable is read anywhere in the scope that declares it: a reference to it, not a
 * write-only assignment target, a property name of the same spelling or a nested declaration
 * that shadows it.
 */
function isVariableRead(scope: Node, name: string): boolean {
  return scope
    .getDescendantsOfKind(SyntaxKind.Identifier)
    .some(
      (identifier) =>
        identifier.getText() === name &&
        isUnshadowedReference(identifier, scope) &&
        !isPlainAssignmentTarget(identifier),
    );
}

/** Whether `parent` passes the value of its operand `node` on as its own value. */
function passesValueOn(node: Node, parent: Node | undefined): boolean {
  if (Node.isParenthesizedExpression(parent)) return true;
  if (Node.isConditionalExpression(parent)) return parent.getCondition() !== node;
  return (
    Node.isBinaryExpression(parent) &&
    isLogicalOperator(parent.getOperatorToken().getKind()) &&
    parent.getRight() === node
  );
}

/**
 * The outermost expression whose value may be `node`'s value: through parentheses, a branch of
 * `?:` and the right side of `&&`, `||` and `??` (`enabled && cart.subscribe(handler)`).
 */
function valueCarrier(node: Node): Node {
  let outer = node;
  let parent = outer.getParent();
  while (parent !== undefined && passesValueOn(outer, parent)) {
    outer = parent;
    parent = outer.getParent();
  }
  return outer;
}

/**
 * Whether a call's result is thrown away: a statement of its own (possibly `void`,
 * parenthesized or conditional). A callback that returns it, such as an `onMount` cleanup, keeps it.
 */
function isResultDiscarded(call: Node): boolean {
  const parent = valueCarrier(call).getParent();
  return Node.isVoidExpression(parent) || Node.isExpressionStatement(parent);
}

/** The variable a `subscribe()` call's unsubscriber is stored in, by declaration or assignment. */
function unsubscriberName(call: Node): string | undefined {
  const value = valueCarrier(call);
  const parent = value.getParent();
  if (Node.isVariableDeclaration(parent) && Node.isIdentifier(parent.getNameNode())) {
    return parent.getName();
  }
  if (
    isPlainAssignment(parent) &&
    parent.getRight() === value &&
    Node.isIdentifier(parent.getLeft())
  ) {
    return parent.getLeft().getText();
  }
  return undefined;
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
    const isDropped = isResultDiscarded(call);
    const unsubscriber = unsubscriberName(call);
    const isUnused =
      unsubscriber !== undefined &&
      !isVariableRead(declaringScope(call, unsubscriber), unsubscriber);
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

/**
 * The opening tags of the markup. Text inside a tag's attributes or inside a `{…}` expression
 * (such as `{'<div>'}`) is not a tag.
 */
function openingTags(markup: string): ReadonlyArray<OpeningTag> {
  const tags: Array<OpeningTag> = [];
  let index = 0;
  while (index < markup.length) {
    const character = markup[index];
    if (character === '{') {
      index = markupExpressionEnd(markup, index);
    } else if (character === '<' && /[a-z]/u.test(markup[index + 1] ?? '')) {
      let nameEnd = index + 1;
      while (nameEnd < markup.length && /[\w-]/u.test(markup[nameEnd] ?? '')) nameEnd += 1;
      const { attributes, end } = readOpeningTag(markup, nameEnd);
      tags.push({ name: markup.slice(index + 1, nameEnd), attributes, offset: index, end });
      index = end;
    } else {
      index += 1;
    }
  }
  return tags;
}

const clickHandlerNames: ReadonlySet<string> = new Set(['on:click', 'onclick']);
const keyboardHandlerNames: ReadonlySet<string> = new Set([
  'on:keydown',
  'on:keyup',
  'on:keypress',
  'onkeydown',
  'onkeyup',
  'onkeypress',
]);

/** Whether an element is hidden from assistive technology through its aria-hidden attribute. */
function isAriaHidden(attributes: ReadonlyArray<Attribute>): boolean {
  const value = attributes.find((attribute) => attribute.name === 'aria-hidden')?.value;
  return value?.replaceAll(/["'{}\s]/gu, '') === 'true';
}

/** Whether an element has `autofocus`, unless it is statically disabled (`autofocus={false}`). */
function isAutofocusEnabled(attributes: ReadonlyArray<Attribute>): boolean {
  const autofocus = attributes.find((attribute) => attribute.name === 'autofocus');
  if (autofocus === undefined) return false;
  const value = autofocus.value?.replaceAll(/\s/gu, '');
  return !['{false}', '{null}', '{undefined}'].includes(value ?? '');
}

/**
 * Accessibility problems specific to Svelte's event syntax (`on:click` / `onclick`), which the
 * generic accessibility aspect (written for JSX `onClick`) does not see: click handlers on
 * elements without a keyboard equivalent, `<a>` handlers without `href`, and `autofocus`.
 * A spread attribute may supply the missing handler, so it exempts the element.
 */
function findAccessibilityProblems(markup: string): Array<SvelteFinding> {
  const findings: Array<SvelteFinding> = [];
  for (const tag of openingTags(markup)) {
    const { attributes, name } = tag;
    const names = new Set(attributes.map((attribute) => attribute.name));
    const line = lineAt(markup, tag.offset);
    const hasClick = [...clickHandlerNames].some((handler) => names.has(handler));
    const isExempt = attributes.some((attribute) => attribute.isSpread) || isAriaHidden(attributes);
    if (
      hasClick &&
      !isExempt &&
      nonInteractiveElements.has(name) &&
      ![...keyboardHandlerNames].some((handler) => names.has(handler))
    ) {
      findings.push({
        severity: 'medium',
        message: `<${name}> has a click handler but no keyboard handler, so keyboard users cannot activate it`,
        line,
        recommendation: `Use a <button> instead, or add role="button", tabindex="0" and an on:keydown/onkeydown handler to the <${name}>.`,
      });
    }
    if (hasClick && !isExempt && name === 'a' && !names.has('href')) {
      findings.push({
        severity: 'medium',
        message:
          '<a> has a click handler but no href, so it is not focusable or announced as a link',
        line,
        recommendation:
          'Use a <button> for actions, or give the link a real `href` for navigation.',
      });
    }
    if (isAutofocusEnabled(attributes)) {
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
  const structure = componentStructure(content);
  const script = instanceScriptSource(content, structure.blocks);
  const scriptFindings = script === undefined ? [] : analyzeInstanceScript(relativePath, script);
  return [...scriptFindings, ...findAccessibilityProblems(markupOf(content, structure))].toSorted(
    (left, right) => left.line - right.line,
  );
}
