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
 * Receivers whose observables complete on their own: `HttpClient` requests emit once and the
 * router completes `ActivatedRoute` streams when the component is destroyed.
 */
const selfCompletingSources = new Set(['http', 'httpClient', 'activatedRoute', 'route']);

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

/** Whether a subscription's source chain ends it by itself or completes on its own. */
function isSelfLimiting(receiver: Node): boolean {
  const calls = [receiver, ...receiver.getDescendantsOfKind(SyntaxKind.CallExpression)].filter(
    (node) => Node.isCallExpression(node),
  );
  const hasCompletingOperator = calls.some((call) => {
    const callee = call.getExpression();
    const name = Node.isPropertyAccessExpression(callee) ? callee.getName() : callee.getText();
    return completingOperators.has(name);
  });
  return (
    hasCompletingOperator ||
    receiver
      .getDescendantsOfKind(SyntaxKind.Identifier)
      .some((identifier) => selfCompletingSources.has(identifier.getText()))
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
    if (isSelfLimiting(callee.getExpression())) continue;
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

/** Text with string literals blanked out (same length), so calls inside them are not matched. */
function withoutStrings(expression: string): string {
  return expression.replaceAll(/'[^']*'|"[^"]*"/gu, (literal) => ' '.repeat(literal.length));
}

/** A binding expression in a template and the offset it starts at. */
interface TemplateExpression {
  readonly text: string;
  readonly offset: number;
}

/** The index just past the `)` that closes the `(` at `openIndex`, or undefined if unbalanced. */
function closingParenthesisEnd(text: string, openIndex: number): number | undefined {
  let depth = 0;
  for (let index = openIndex; index < text.length; index += 1) {
    if (text[index] === '(') depth += 1;
    if (text[index] === ')') {
      depth -= 1;
      if (depth === 0) return index + 1;
    }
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
    const end = template.indexOf('}}', start + 2);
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

/** A component template, inline or external, and where its first line sits. */
interface TemplateSource {
  readonly text: string;
  /** Line in `filePath` (or in the component file) of the template's first line. */
  readonly firstLine: number;
  readonly filePath?: string;
}

function templateFinding(
  source: TemplateSource,
  offset: number,
  finding: Omit<AngularFinding, 'line' | 'filePath'>,
): AngularFinding {
  return {
    ...finding,
    line: source.firstLine + lineAt(source.text, offset) - 1,
    ...(source.filePath === undefined ? {} : { filePath: source.filePath }),
  };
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
    // A call on the component itself: a name not preceded by `.`, `$` or a word character.
    for (const match of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)\s*\(/gu)) {
      const name = match[1] ?? '';
      if (!methodNames.has(name)) continue;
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
    return { text: inlineText, firstLine: getNodeLine(inline) };
  }
  const templateUrl = stringValue(optionValue(options, 'templateUrl'));
  if (templateUrl === undefined) return undefined;
  const filePath = resolveTemplatePath(relativePath, templateUrl);
  const text = templates.get(filePath);
  return text === undefined ? undefined : { text, firstLine: 1, filePath };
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
