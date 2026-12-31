import path from 'node:path';
import {
  type ClassDeclaration,
  type Decorator,
  Node,
  type ObjectLiteralExpression,
  type SourceFile,
  SyntaxKind,
} from 'ts-morph';

import { type Severity } from '../../types';
import { disposeSourceFile, getNodeLine, parseSourceFile } from '../../utils/astParser';

/** One Angular pattern problem, in the component file or in its external template. */
export interface AngularFinding {
  readonly severity: Severity;
  readonly message: string;
  /** 1-based line, when the problem sits on one. */
  readonly line?: number | undefined;
  readonly recommendation: string;
  /** Project-relative path of the external template, when the finding sits there. */
  readonly filePath?: string;
}

/** Operators that end a subscription on their own, so no teardown is needed. */
const completingOperators = new Set([
  'takeUntilDestroyed',
  'takeUntil',
  'take',
  'first',
  'takeWhile',
  'single',
]);

/**
 * Operators that keep subscribing after an earlier completion: a flattening operator keeps its
 * inner stream alive, `repeat` resubscribes and the `*With` combinators subscribe further
 * streams, so the completion must come later.
 */
const resubscribingOperators = new Set([
  'switchMap',
  'mergeMap',
  'flatMap',
  'concatMap',
  'exhaustMap',
  'mergeAll',
  'switchAll',
  'concatAll',
  'exhaustAll',
  'expand',
  'repeat',
  'repeatWhen',
  'concatWith',
  'mergeWith',
  'combineLatestWith',
]);

/**
 * Injected services whose observables complete on their own: `HttpClient` requests emit once and
 * the router completes `ActivatedRoute` streams when the component is destroyed.
 */
const selfCompletingServices = new Set(['HttpClient', 'ActivatedRoute']);

/** A component this large re-checks a lot on every change detection cycle without OnPush. */
const largeTemplateLineCount = 100;
const largeClassLineCount = 250;

/** Angular view types with a lifecycle: components and directives. */
const viewDecoratorNames: ReadonlyArray<string> = ['Component', 'Directive'];

function withSourceFile<T>(
  relativePath: string,
  content: string,
  fallback: T,
  analyze: (sourceFile: SourceFile) => T,
): T {
  const sourceFile = parseSourceFile(relativePath, content);
  if (sourceFile === undefined) return fallback;
  try {
    return analyze(sourceFile);
  } finally {
    disposeSourceFile(sourceFile);
  }
}

function decoratorOptions(decorator: Decorator): ObjectLiteralExpression | undefined {
  const [options] = decorator.getArguments();
  return Node.isObjectLiteralExpression(options) ? options : undefined;
}

/** The initializer of a property in a decorator's options object, if it is set. */
function optionValue(options: ObjectLiteralExpression | undefined, name: string): Node | undefined {
  const property = options?.getProperty(name);
  return Node.isPropertyAssignment(property) ? property.getInitializer() : undefined;
}

function stringValue(node: Node | undefined): string | undefined {
  return Node.isStringLiteral(node) || Node.isNoSubstitutionTemplateLiteral(node)
    ? node.getLiteralText()
    : undefined;
}

/** The `@Component` decorator of a class, if it has one. */
function componentDecorator(classDeclaration: ClassDeclaration): Decorator | undefined {
  return classDeclaration.getDecorator('Component');
}

/** The project-relative path a `templateUrl` points to, from the component's directory. */
function resolveTemplatePath(relativePath: string, templateUrl: string): string {
  return path.posix.normalize(path.posix.join(path.posix.dirname(relativePath), templateUrl));
}

/** The external templates (`templateUrl`) of the components a file declares. */
export function templatePathsOf(relativePath: string, content: string): ReadonlyArray<string> {
  return withSourceFile(relativePath, content, [], (sourceFile) =>
    sourceFile.getClasses().flatMap((classDeclaration) => {
      const decorator = componentDecorator(classDeclaration);
      if (decorator === undefined) return [];
      const templateUrl = stringValue(optionValue(decoratorOptions(decorator), 'templateUrl'));
      return templateUrl === undefined ? [] : [resolveTemplatePath(relativePath, templateUrl)];
    }),
  );
}

/** The name of the operator a `pipe()` argument applies, such as `take` for `take(1)`. */
function operatorName(argument: Node): string | undefined {
  if (!Node.isCallExpression(argument))
    return Node.isIdentifier(argument) ? argument.getText() : undefined;
  const callee = argument.getExpression();
  return Node.isPropertyAccessExpression(callee) ? callee.getName() : callee.getText();
}

/**
 * The operators that govern a subscribed stream, in the order they apply: the arguments of each
 * `pipe()` along the receiver chain, innermost first. Operators inside a projection callback
 * (the inner stream of a `switchMap`) are not part of it.
 */
function governingOperators(receiver: Node): ReadonlyArray<string> {
  const pipes: Array<ReadonlyArray<string>> = [];
  let node: Node | undefined = receiver;
  while (node !== undefined) {
    if (Node.isCallExpression(node)) {
      const callee = node.getExpression();
      if (Node.isPropertyAccessExpression(callee) && callee.getName() === 'pipe') {
        pipes.unshift(node.getArguments().flatMap((argument) => operatorName(argument) ?? []));
      }
      node = callee;
    } else if (Node.isPropertyAccessExpression(node)) {
      node = node.getExpression();
    } else {
      node = undefined;
    }
  }
  return pipes.flat();
}

/**
 * Whether the stream ends: its last completing operator (or, for a source that completes on its
 * own, the source itself) is followed by no operator that keeps subscribing.
 */
function hasEffectiveCompletion(
  operators: ReadonlyArray<string>,
  doesSourceComplete: boolean,
): boolean {
  const lastCompletion = operators.findLastIndex((name) => completingOperators.has(name));
  if (lastCompletion === -1 && !doesSourceComplete) return false;
  return !operators.slice(lastCompletion + 1).some((name) => resubscribingOperators.has(name));
}

/** The name of the component member a receiver chain starts from, if it starts at one. */
function sourceMemberName(receiver: Node): string | undefined {
  let node: Node | undefined = receiver;
  while (node !== undefined) {
    if (Node.isCallExpression(node)) {
      node = node.getExpression();
    } else if (Node.isPropertyAccessExpression(node)) {
      const object = node.getExpression();
      if (object.getKind() === SyntaxKind.ThisKeyword) return node.getName();
      node = object;
    } else {
      node = undefined;
    }
  }
  return undefined;
}

/**
 * The service type a member holds, from its type annotation or its `inject()` argument, for a
 * property or a constructor parameter property.
 */
function injectedTypeName(
  classDeclaration: ClassDeclaration,
  memberName: string,
): string | undefined {
  const property = classDeclaration.getProperty(memberName);
  const parameter = classDeclaration
    .getConstructors()
    .flatMap((constructor) => constructor.getParameters())
    .find((candidate) => candidate.isParameterProperty() && candidate.getName() === memberName);
  const declaration = property ?? parameter;
  if (declaration === undefined) return undefined;
  const typeNode = declaration.getTypeNode();
  if (typeNode !== undefined) return typeNode.getText();
  const initializer = declaration.getInitializer();
  if (!Node.isCallExpression(initializer) || initializer.getExpression().getText() !== 'inject') {
    return undefined;
  }
  return initializer.getArguments()[0]?.getText();
}

/** Whether a source completes on its own because it comes from a self-completing service. */
function isSelfCompletingSource(classDeclaration: ClassDeclaration, receiver: Node): boolean {
  const memberName = sourceMemberName(receiver);
  if (memberName === undefined) return false;
  const typeName = injectedTypeName(classDeclaration, memberName);
  return typeName !== undefined && selfCompletingServices.has(typeName);
}

/** Whether a subscription's stream is ended by its operators or completes on its own. */
function isSelfLimiting(classDeclaration: ClassDeclaration, receiver: Node): boolean {
  return hasEffectiveCompletion(
    governingOperators(receiver),
    isSelfCompletingSource(classDeclaration, receiver),
  );
}

/**
 * `subscribe()` calls in a component or directive whose subscription is neither kept (so it
 * could be unsubscribed) nor ended by an operator such as `takeUntilDestroyed`: it outlives the
 * view and keeps the instance alive.
 */
function findUnmanagedSubscriptions(classDeclaration: ClassDeclaration): Array<AngularFinding> {
  const findings: Array<AngularFinding> = [];
  for (const call of classDeclaration.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const callee = call.getExpression();
    if (!Node.isPropertyAccessExpression(callee) || callee.getName() !== 'subscribe') continue;
    // A subscription that is assigned, returned or added to a collection can be torn down.
    if (!Node.isExpressionStatement(call.getParent())) continue;
    if (isSelfLimiting(classDeclaration, callee.getExpression())) continue;
    findings.push({
      severity: 'medium',
      message: `subscribe() in ${classDeclaration.getName() ?? 'an anonymous class'} is never unsubscribed, so it outlives the view`,
      line: getNodeLine(call),
      recommendation:
        'Pipe the source through `takeUntilDestroyed()` (or `takeUntil` a destroy notifier), use the `async` pipe or `toSignal()`, or keep the Subscription and unsubscribe in ngOnDestroy.',
    });
  }
  return findings;
}

/**
 * The index just past the string literal that opens at `start` (escaped quotes included), or
 * the end of the text when it never closes.
 */
function stringLiteralEnd(text: string, start: number): number {
  const quote = text[start];
  for (let index = start + 1; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1;
    } else if (text[index] === quote) {
      return index + 1;
    }
  }
  return text.length;
}

function isQuote(character: string | undefined): boolean {
  return character === "'" || character === '"';
}

/** Text with string literals blanked out (same length), so calls inside them are not matched. */
function withoutStrings(expression: string): string {
  let result = '';
  let index = 0;
  while (index < expression.length) {
    if (isQuote(expression[index])) {
      const end = stringLiteralEnd(expression, index);
      result += ' '.repeat(end - index);
      index = end;
    } else {
      result += expression[index] ?? '';
      index += 1;
    }
  }
  return result;
}

/**
 * The index of the `}}` that closes an interpolation whose body starts at `start`, or -1.
 * A `}}` inside a string literal does not close it.
 */
function interpolationEnd(template: string, start: number): number {
  let index = start;
  while (index < template.length) {
    if (isQuote(template[index])) {
      index = stringLiteralEnd(template, index);
    } else if (template.startsWith('}}', index)) {
      return index;
    } else {
      index += 1;
    }
  }
  return -1;
}

/** A template with its HTML comments blanked out, keeping newlines so lines stay accurate. */
function withoutHtmlComments(template: string): string {
  return template.replaceAll(/<!--[\s\S]*?-->/gu, (comment) =>
    comment.replaceAll(/[^\n]/gu, (match) => ' '.repeat(match.length)),
  );
}

/** A binding expression in a template and the offset it starts at. */
interface TemplateExpression {
  readonly text: string;
  readonly offset: number;
}

/**
 * The index just past the `)` that closes the `(` at `openIndex`, or undefined if unbalanced.
 * Parentheses inside string literals do not count.
 */
function closingParenthesisEnd(text: string, openIndex: number): number | undefined {
  let depth = 0;
  let index = openIndex;
  while (index < text.length) {
    const character = text[index];
    if (isQuote(character)) {
      index = stringLiteralEnd(text, index);
      continue;
    }
    if (character === '(') depth += 1;
    if (character === ')') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
    index += 1;
  }
  return undefined;
}

/**
 * The expressions a template evaluates on every change detection cycle: interpolations,
 * property and structural bindings, and the conditions of `@if`, `@switch`, `@case` and
 * `@for` blocks. Event bindings such as `(click)` only run when the event fires.
 */
function templateExpressions(template: string): ReadonlyArray<TemplateExpression> {
  const expressions: Array<TemplateExpression> = [];
  let start = template.indexOf('{{');
  while (start !== -1) {
    const end = interpolationEnd(template, start + 2);
    if (end === -1) break;
    expressions.push({ text: template.slice(start + 2, end), offset: start + 2 });
    start = template.indexOf('{{', end + 2);
  }
  const bindingPattern = /\s(?:\[[^\]]+\]|bind-[\w.-]+|\*\w+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gu;
  for (const match of template.matchAll(bindingPattern)) {
    const text = match[1] ?? match[2] ?? '';
    expressions.push({ text, offset: match.index + match[0].length - text.length - 1 });
  }
  for (const match of template.matchAll(/@(?:if|else if|switch|case|for)\s*\(/gu)) {
    const openIndex = match.index + match[0].length - 1;
    const end = closingParenthesisEnd(template, openIndex);
    if (end !== undefined) {
      expressions.push({ text: template.slice(openIndex + 1, end - 1), offset: openIndex + 1 });
    }
  }
  return expressions;
}

/** 1-based line of an offset in a text. */
function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = 0; index < offset && index < text.length; index += 1) {
    if (text[index] === '\n') line += 1;
  }
  return line;
}

/** How many UTF-16 units the escape sequence at `index` (a backslash) decodes to, and its length. */
function escapeSequence(
  raw: string,
  index: number,
): { readonly units: number; readonly length: number } {
  const next = raw[index + 1];
  if (next === 'x') return { units: 1, length: 4 };
  if (next !== 'u') return { units: 1, length: 2 };
  if (raw[index + 2] !== '{') return { units: 1, length: 6 };
  const close = raw.indexOf('}', index + 3);
  if (close === -1) return { units: 1, length: raw.length - index };
  const codePoint = Number.parseInt(raw.slice(index + 3, close), 16);
  return { units: codePoint > 0xff_ff ? 2 : 1, length: close + 1 - index };
}

/**
 * For each UTF-16 unit of a literal's decoded text, the 0-based line of the raw source it comes
 * from: escaped newlines (`\n`) stay on their source line, while line continuations and real
 * line breaks (in a template literal) move to the next one.
 */
function decodedLineOffsets(raw: string): ReadonlyArray<number> {
  const lines: Array<number> = [];
  let line = 0;
  let index = 0;
  while (index < raw.length) {
    const character = raw[index];
    if (character === '\\' && (raw[index + 1] === '\n' || raw[index + 1] === '\r')) {
      index += raw.startsWith('\r\n', index + 1) ? 3 : 2;
      line += 1;
    } else if (character === '\\') {
      const { units, length } = escapeSequence(raw, index);
      for (let unit = 0; unit < units; unit += 1) lines.push(line);
      index += length;
    } else if (character === '\n' || character === '\r') {
      lines.push(line);
      index += raw.startsWith('\r\n', index) ? 2 : 1;
      line += 1;
    } else {
      lines.push(line);
      index += 1;
    }
  }
  return lines;
}

/** A component template, inline or external, and how its offsets map to source lines. */
interface TemplateSource {
  readonly text: string;
  /** 1-based line in `filePath` (or in the component file) of an offset in `text`. */
  readonly lineOf: (offset: number) => number;
  readonly filePath?: string;
}

/**
 * The template of an inline `template` literal. Offsets are mapped back through the raw literal,
 * since its decoded text can contain newlines (`\n` escapes) that are not source line breaks.
 */
function inlineTemplateSource(literal: Node, decodedText: string): TemplateSource {
  const firstLine = getNodeLine(literal);
  const lineOffsets = decodedLineOffsets(literal.getText().slice(1, -1));
  const lastOffset = lineOffsets.at(-1) ?? 0;
  return {
    text: withoutHtmlComments(decodedText),
    lineOf: (offset: number): number => firstLine + (lineOffsets[offset] ?? lastOffset),
  };
}

function templateFinding(
  source: TemplateSource,
  offset: number,
  finding: Omit<AngularFinding, 'line' | 'filePath'>,
): AngularFinding {
  return {
    ...finding,
    line: source.lineOf(offset),
    ...(source.filePath === undefined ? {} : { filePath: source.filePath }),
  };
}

/** Whether the name at `index` follows a `.`, with or without whitespace in between. */
function isMemberAccess(text: string, index: number): boolean {
  return text.slice(0, index).trimEnd().endsWith('.');
}

/** Component methods a template calls in a binding, which re-run on every change detection. */
function findTemplateMethodCalls(
  source: TemplateSource,
  methodNames: ReadonlySet<string>,
): Array<AngularFinding> {
  const findings: Array<AngularFinding> = [];
  const reported = new Set<string>();
  for (const expression of templateExpressions(source.text)) {
    const text = withoutStrings(expression.text);
    // A call on the component itself: a bare name (not a member of another object) or one
    // reached through an explicit `this.`.
    for (const match of text.matchAll(/(?<![\w$.])(?:this\s*\.\s*)?([A-Za-z_$][\w$]*)\s*\(/gu)) {
      const name = match[1] ?? '';
      if (!methodNames.has(name) || isMemberAccess(text, match.index)) continue;
      const offset = expression.offset + match.index;
      const finding = templateFinding(source, offset, {
        severity: 'low',
        message: `Template calls method ${name}() in a binding, which re-runs on every change detection cycle`,
        recommendation:
          'Move the logic out of the template: derive the value in a `computed()` signal, a pure pipe or a property updated when its inputs change.',
      });
      const key = `${name}:${String(finding.line)}`;
      if (!reported.has(key)) {
        reported.add(key);
        findings.push(finding);
      }
    }
  }
  return findings;
}

/** `*ngFor` loops without `trackBy`, which re-create every row's DOM when the list changes. */
function findNgForWithoutTrackBy(source: TemplateSource): Array<AngularFinding> {
  const findings: Array<AngularFinding> = [];
  for (const match of source.text.matchAll(/\*ngFor\s*=\s*(?:"([^"]*)"|'([^']*)')/gu)) {
    const expression = match[1] ?? match[2] ?? '';
    if (/\btrackBy\s*:/u.test(expression)) continue;
    findings.push(
      templateFinding(source, match.index, {
        severity: 'low',
        message: '*ngFor without trackBy re-creates every item when the list changes',
        recommendation:
          'Add `trackBy` with a function returning a stable id, or migrate to `@for (item of items; track item.id)`.',
      }),
    );
  }
  return findings;
}

/** The template of a component: inline (`template`) or read from `templateUrl`. */
function templateSourceOf(
  relativePath: string,
  options: ObjectLiteralExpression | undefined,
  templates: ReadonlyMap<string, string>,
): TemplateSource | undefined {
  const inline = optionValue(options, 'template');
  const inlineText = stringValue(inline);
  if (inline !== undefined && inlineText !== undefined) {
    return inlineTemplateSource(inline, inlineText);
  }
  const templateUrl = stringValue(optionValue(options, 'templateUrl'));
  if (templateUrl === undefined) return undefined;
  const filePath = resolveTemplatePath(relativePath, templateUrl);
  const text = templates.get(filePath);
  if (text === undefined) return undefined;
  const withoutComments = withoutHtmlComments(text);
  return {
    text: withoutComments,
    lineOf: (offset: number): number => lineAt(withoutComments, offset),
    filePath,
  };
}

function isOnPush(options: ObjectLiteralExpression | undefined): boolean {
  const strategy = optionValue(options, 'changeDetection');
  return strategy !== undefined && /\bOnPush$/u.test(strategy.getText());
}

/** A large component that keeps the default change detection strategy. */
function findDefaultChangeDetection(
  classDeclaration: ClassDeclaration,
  decorator: Decorator,
  template: TemplateSource | undefined,
): AngularFinding | undefined {
  if (isOnPush(decoratorOptions(decorator))) return undefined;
  const templateLines = template === undefined ? 0 : template.text.split('\n').length;
  const classLines =
    classDeclaration.getEndLineNumber() - classDeclaration.getStartLineNumber() + 1;
  if (templateLines < largeTemplateLineCount && classLines < largeClassLineCount) return undefined;
  return {
    severity: 'low',
    message: `Large component ${classDeclaration.getName() ?? '(anonymous)'} uses the default change detection strategy`,
    line: getNodeLine(decorator),
    recommendation:
      'Set `changeDetection: ChangeDetectionStrategy.OnPush` and feed the component through inputs, signals or the `async` pipe, so Angular only re-checks it when its data changes.',
  };
}

function analyzeComponentClass(
  relativePath: string,
  classDeclaration: ClassDeclaration,
  templates: ReadonlyMap<string, string>,
): Array<AngularFinding> {
  const findings = findUnmanagedSubscriptions(classDeclaration);
  const decorator = componentDecorator(classDeclaration);
  if (decorator === undefined) return findings;
  const template = templateSourceOf(relativePath, decoratorOptions(decorator), templates);
  const changeDetection = findDefaultChangeDetection(classDeclaration, decorator, template);
  if (changeDetection !== undefined) findings.push(changeDetection);
  if (template !== undefined) {
    const methodNames = new Set(classDeclaration.getMethods().map((method) => method.getName()));
    findings.push(
      ...findTemplateMethodCalls(template, methodNames),
      ...findNgForWithoutTrackBy(template),
    );
  }
  return findings;
}

/**
 * Angular pitfalls in one TypeScript file: subscriptions a component or directive never ends,
 * large components with default change detection, and, in their templates, method calls in
 * bindings and `*ngFor` without `trackBy`. `templates` holds the external templates the file's
 * components point to (see `templatePathsOf`), keyed by project-relative path.
 */
export function analyzeAngularFile(
  relativePath: string,
  content: string,
  templates: ReadonlyMap<string, string> = new Map(),
): ReadonlyArray<AngularFinding> {
  return withSourceFile(relativePath, content, [], (sourceFile) =>
    sourceFile
      .getClasses()
      .filter((classDeclaration) =>
        viewDecoratorNames.some((name) => classDeclaration.getDecorator(name) !== undefined),
      )
      .flatMap((classDeclaration) =>
        analyzeComponentClass(relativePath, classDeclaration, templates),
      ),
  );
}
