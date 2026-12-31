import {
  type CallExpression,
  Node,
  type SourceFile,
  SyntaxKind,
  type VariableDeclaration,
  VariableDeclarationKind,
} from 'ts-morph';

import { type Severity } from '../../types';
import { disposeSourceFile, getNodeLine, parseSourceFile } from '../../utils/astParser';

/** One resource efficiency problem in a source file. */
export interface ResourceEfficiencyFinding {
  readonly severity: Severity;
  readonly message: string;
  /** 1-based line in the source file. */
  readonly line: number;
  readonly recommendation: string;
}

/** Polling faster than this keeps the network, the server and the device busy. */
export const shortPollingThresholdMilliseconds = 5000;

/** How many same-file function calls a network-call search follows (`refresh()` → `load()`). */
const maximumCallDepth = 2;

/** Functions that make a network request when called directly. */
const networkFunctionNames: ReadonlySet<string> = new Set([
  'fetch',
  '$fetch',
  'ofetch',
  'ky',
  'axios',
  'got',
]);

/** HTTP clients whose request methods make a network request (`axios.get`, `this.http.get`). */
const networkClientNames: ReadonlySet<string> = new Set([
  'axios',
  'ky',
  'got',
  'http',
  'https',
  'httpClient',
]);

/** Client methods that send a request; other methods (`axios.create`, `http.createServer`) do not. */
const requestMethodNames: ReadonlySet<string> = new Set([
  'get',
  'post',
  'put',
  'patch',
  'delete',
  'head',
  'options',
  'request',
  'jsonp',
]);

/** Calls that run an inline callback argument right away (or once its promise settles). */
const executingCalleeNames: ReadonlySet<string> = new Set([
  'map',
  'forEach',
  'filter',
  'reduce',
  'reduceRight',
  'flatMap',
  'some',
  'every',
  'find',
  'findIndex',
  'findLast',
  'findLastIndex',
  'sort',
  'toSorted',
  'then',
  'catch',
  'finally',
]);

/** Data-fetching library options that poll on an interval in milliseconds. */
const pollingOptionNames: ReadonlySet<string> = new Set([
  'refetchInterval',
  'refreshInterval',
  'pollInterval',
  'pollingInterval',
]);

const effectHookNames: ReadonlySet<string> = new Set(['useEffect', 'useLayoutEffect']);

const pollingRecommendation =
  'Poll less often (and pause while the tab is hidden), or push updates with WebSockets or Server-Sent Events instead of asking the server repeatedly.';

/** The name a callee ends in: `fetch` for `fetch`, `get` for `axios.get`. */
function calleeName(call: CallExpression): string {
  const callee = call.getExpression();
  if (Node.isIdentifier(callee)) return callee.getText();
  return Node.isPropertyAccessExpression(callee) ? callee.getName() : '';
}

/** Whether a call makes a network request: `fetch()`, `axios.get()`, `this.http.get()`. */
function isNetworkCall(call: CallExpression): boolean {
  const callee = call.getExpression();
  if (Node.isIdentifier(callee)) return networkFunctionNames.has(callee.getText());
  if (!Node.isPropertyAccessExpression(callee)) return false;
  const target = callee.getExpression();
  const targetName = Node.isPropertyAccessExpression(target) ? target.getName() : target.getText();
  if (targetName === 'window' || targetName === 'globalThis') return callee.getName() === 'fetch';
  return networkClientNames.has(targetName) && requestMethodNames.has(callee.getName());
}

function isFunctionBoundary(node: Node): boolean {
  return (
    Node.isArrowFunction(node) ||
    Node.isFunctionExpression(node) ||
    Node.isFunctionDeclaration(node) ||
    Node.isMethodDeclaration(node) ||
    Node.isConstructorDeclaration(node) ||
    Node.isGetAccessorDeclaration(node) ||
    Node.isSetAccessorDeclaration(node)
  );
}

/** The outermost expression around `node` that only parenthesizes it. */
function unparenthesized(node: Node): Node {
  let outer = node;
  let parent = outer.getParent();
  while (Node.isParenthesizedExpression(parent)) {
    outer = parent;
    parent = outer.getParent();
  }
  return outer;
}

/**
 * Whether a nested function runs when the code around it runs: an immediately invoked function,
 * or an inline callback of an array method or a promise (`items.map(...)`, `.then(...)`).
 * Event handlers, timers, effects and other callbacks only run later, if at all.
 */
function isInvokedInline(nestedFunction: Node): boolean {
  if (!Node.isArrowFunction(nestedFunction) && !Node.isFunctionExpression(nestedFunction)) {
    return false;
  }
  const outer = unparenthesized(nestedFunction);
  const parent = outer.getParent();
  if (!Node.isCallExpression(parent)) return false;
  if (parent.getExpression() === outer) return true;
  return parent.getArguments().includes(outer) && executingCalleeNames.has(calleeName(parent));
}

/** Whether `node` runs whenever `scope` runs: not inside a function that only runs later. */
function runsWith(node: Node, scope: Node): boolean {
  let ancestor = node.getParent();
  while (ancestor !== undefined && ancestor !== scope) {
    if (isFunctionBoundary(ancestor) && !isInvokedInline(ancestor)) return false;
    ancestor = ancestor.getParent();
  }
  return ancestor === scope;
}

/** The calls that run whenever `scope` (a function) runs. */
function executedCalls(scope: Node): ReadonlyArray<CallExpression> {
  return scope
    .getDescendantsOfKind(SyntaxKind.CallExpression)
    .filter((call) => runsWith(call, scope));
}

/** The declaration of `name` in a binding name: the declaration itself or a binding element. */
function bindingFor(nameNode: Node, declaration: Node, name: string): Node | undefined {
  if (Node.isIdentifier(nameNode)) return nameNode.getText() === name ? declaration : undefined;
  return nameNode
    .getDescendantsOfKind(SyntaxKind.BindingElement)
    .find((element) => element.getNameNode().getText() === name);
}

function variableBinding(
  declarations: ReadonlyArray<VariableDeclaration>,
  name: string,
): Node | undefined {
  for (const declaration of declarations) {
    const binding = bindingFor(declaration.getNameNode(), declaration, name);
    if (binding !== undefined) return binding;
  }
  return undefined;
}

/** The declaration of `name` that a scope node introduces itself, if any. */
function declarationInScope(scope: Node, name: string): Node | undefined {
  if (isFunctionBoundary(scope) && Node.isFunctionLikeDeclaration(scope)) {
    const parameter = scope
      .getParameters()
      .map((candidate) => bindingFor(candidate.getNameNode(), candidate, name))
      .find((binding) => binding !== undefined);
    if (parameter !== undefined) return parameter;
  }
  if (
    Node.isSourceFile(scope) ||
    Node.isBlock(scope) ||
    Node.isCaseClause(scope) ||
    Node.isDefaultClause(scope) ||
    Node.isModuleBlock(scope)
  ) {
    for (const statement of scope.getStatements()) {
      if (Node.isFunctionDeclaration(statement) && statement.getName() === name) return statement;
      if (Node.isVariableStatement(statement)) {
        const binding = variableBinding(statement.getDeclarations(), name);
        if (binding !== undefined) return binding;
      }
    }
  }
  if (Node.isForStatement(scope) || Node.isForOfStatement(scope) || Node.isForInStatement(scope)) {
    const initializer = scope.getInitializer();
    if (Node.isVariableDeclarationList(initializer)) {
      return variableBinding(initializer.getDeclarations(), name);
    }
  }
  if (Node.isCatchClause(scope)) {
    const variable = scope.getVariableDeclaration();
    return variable === undefined ? undefined : variableBinding([variable], name);
  }
  return undefined;
}

/** The same-file declaration an identifier refers to at its use site, by lexical scope. */
function resolveDeclaration(identifier: Node): Node | undefined {
  const name = identifier.getText();
  let scope = identifier.getParent();
  while (scope !== undefined) {
    const declaration = declarationInScope(scope, name);
    if (declaration !== undefined) return declaration;
    scope = scope.getParent();
  }
  return undefined;
}

/** The function an identifier refers to: a function declaration or a variable holding one. */
function resolveFunction(identifier: Node): Node | undefined {
  const declaration = resolveDeclaration(identifier);
  if (Node.isFunctionDeclaration(declaration)) return declaration;
  if (!Node.isVariableDeclaration(declaration)) return undefined;
  const initializer = declaration.getInitializer();
  return Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer)
    ? initializer
    : undefined;
}

/** The same-file function a call runs, when it calls one by name. */
function calledFunction(call: CallExpression): Node | undefined {
  const callee = call.getExpression();
  return Node.isIdentifier(callee) ? resolveFunction(callee) : undefined;
}

/**
 * Whether running a function makes a network request: a network call that runs with it, or a
 * same-file function it calls (followed up to {@link maximumCallDepth} levels).
 */
function makesNetworkRequest(scope: Node, depth = maximumCallDepth): boolean {
  const calls = executedCalls(scope);
  if (calls.some((call) => isNetworkCall(call))) return true;
  if (depth === 0) return false;
  return calls.some((call) => {
    const target = calledFunction(call);
    return target !== undefined && target !== scope && makesNetworkRequest(target, depth - 1);
  });
}

/** Whether a call makes a network request itself or through the same-file function it runs. */
function startsNetworkRequest(call: CallExpression, caller: Node): boolean {
  if (isNetworkCall(call)) return true;
  const target = calledFunction(call);
  return target !== undefined && target !== caller && makesNetworkRequest(target);
}

/** A callback argument as a function node: inline, or a same-file function passed by name. */
function callbackFunction(argument: Node | undefined): Node | undefined {
  if (Node.isArrowFunction(argument) || Node.isFunctionExpression(argument)) return argument;
  return Node.isIdentifier(argument) ? resolveFunction(argument) : undefined;
}

/**
 * The value of a constant number expression in milliseconds: a literal, a product or sum of
 * them (`5 * 1000`), or a same-file `const` holding one.
 */
function constantMilliseconds(
  node: Node | undefined,
  depth = maximumCallDepth,
): number | undefined {
  if (Node.isNumericLiteral(node)) return node.getLiteralValue();
  if (Node.isParenthesizedExpression(node)) {
    return constantMilliseconds(node.getExpression(), depth);
  }
  if (Node.isBinaryExpression(node)) {
    const left = constantMilliseconds(node.getLeft(), depth);
    const right = constantMilliseconds(node.getRight(), depth);
    if (left === undefined || right === undefined) return undefined;
    const operator = node.getOperatorToken().getKind();
    if (operator === SyntaxKind.AsteriskToken) return left * right;
    return operator === SyntaxKind.PlusToken ? left + right : undefined;
  }
  if (Node.isIdentifier(node) && depth > 0) {
    const declaration = resolveDeclaration(node);
    if (!Node.isVariableDeclaration(declaration)) return undefined;
    const isConstant =
      declaration.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const;
    return isConstant ? constantMilliseconds(declaration.getInitializer(), depth - 1) : undefined;
  }
  return undefined;
}

function isShortInterval(milliseconds: number | undefined): milliseconds is number {
  return (
    milliseconds !== undefined &&
    milliseconds > 0 &&
    milliseconds < shortPollingThresholdMilliseconds
  );
}

/** `setInterval(callback, delay)` calls that make a network request more often than the threshold. */
function findShortPolling(sourceFile: SourceFile): Array<ResourceEfficiencyFinding> {
  const findings: Array<ResourceEfficiencyFinding> = [];
  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (calleeName(call) !== 'setInterval') continue;
    const [callbackArgument, delayArgument] = call.getArguments();
    // An omitted delay means 0: the timer fires as often as the runtime allows.
    const delay = delayArgument === undefined ? 0 : constantMilliseconds(delayArgument);
    const callback = callbackFunction(callbackArgument);
    const isShort = delay === 0 || isShortInterval(delay);
    if (!isShort || callback === undefined || !makesNetworkRequest(callback)) continue;
    const frequency = delay === 0 ? 'without a delay' : `every ${delay.toString()} ms`;
    findings.push({
      severity: 'medium',
      message: `setInterval makes a network request ${frequency} (short polling)`,
      line: getNodeLine(call),
      recommendation: pollingRecommendation,
    });
  }
  return findings;
}

/** Data-fetching options (`refetchInterval`, `refreshInterval`, `pollInterval`) below the threshold. */
function findShortPollingOptions(sourceFile: SourceFile): Array<ResourceEfficiencyFinding> {
  const findings: Array<ResourceEfficiencyFinding> = [];
  for (const property of sourceFile.getDescendantsOfKind(SyntaxKind.PropertyAssignment)) {
    const name = property.getName();
    if (!pollingOptionNames.has(name)) continue;
    const interval = constantMilliseconds(property.getInitializer());
    if (!isShortInterval(interval)) continue;
    findings.push({
      severity: 'medium',
      message: `${name} polls every ${interval.toString()} ms (short polling)`,
      line: getNodeLine(property),
      recommendation: pollingRecommendation,
    });
  }
  return findings;
}

/** `useEffect(callback)` without a dependency array whose callback makes a network request. */
function findEffectsFetchingEveryRender(sourceFile: SourceFile): Array<ResourceEfficiencyFinding> {
  const findings: Array<ResourceEfficiencyFinding> = [];
  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const hook = calleeName(call);
    const callbackArguments = call.getArguments();
    if (!effectHookNames.has(hook) || callbackArguments.length !== 1) continue;
    const callback = callbackFunction(callbackArguments[0]);
    if (callback === undefined || !makesNetworkRequest(callback)) continue;
    findings.push({
      severity: 'high',
      message: `${hook} without a dependency array makes a network request after every render`,
      line: getNodeLine(call),
      recommendation:
        'Pass the values the request depends on as the dependency array (`[]` to fetch once), or use a caching data-fetching library such as TanStack Query or SWR.',
    });
  }
  return findings;
}

function returnsJsx(component: Node): boolean {
  return (
    component.getFirstDescendantByKind(SyntaxKind.JsxElement) !== undefined ||
    component.getFirstDescendantByKind(SyntaxKind.JsxSelfClosingElement) !== undefined ||
    component.getFirstDescendantByKind(SyntaxKind.JsxFragment) !== undefined
  );
}

function isComponentName(name: string | undefined): boolean {
  return name !== undefined && /^[A-Z]/u.test(name);
}

/** Synchronous (client) component functions: PascalCase, not `async`, rendering JSX. */
function clientComponents(sourceFile: SourceFile): ReadonlyArray<Node> {
  const components: Array<Node> = [];
  for (const declaration of sourceFile.getDescendantsOfKind(SyntaxKind.FunctionDeclaration)) {
    if (isComponentName(declaration.getName()) && !declaration.isAsync()) {
      components.push(declaration);
    }
  }
  for (const variable of sourceFile.getDescendantsOfKind(SyntaxKind.VariableDeclaration)) {
    const initializer = variable.getInitializer();
    const isFunction = Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer);
    if (isFunction && isComponentName(variable.getName()) && !initializer.isAsync()) {
      components.push(initializer);
    }
  }
  return components.filter((component) => returnsJsx(component));
}

/**
 * Network requests a client component starts while rendering, directly or through a same-file
 * function it calls: each render (and each re-render) sends the request again. Requests in
 * event handlers and effects do not run while rendering, and async server components fetch
 * while rendering by design.
 */
function findFetchDuringRender(sourceFile: SourceFile): Array<ResourceEfficiencyFinding> {
  const findings: Array<ResourceEfficiencyFinding> = [];
  for (const component of clientComponents(sourceFile)) {
    const call = executedCalls(component).find((candidate) =>
      startsNetworkRequest(candidate, component),
    );
    if (call === undefined) continue;
    findings.push({
      severity: 'high',
      message:
        'Component makes a network request while rendering, so every re-render fetches again',
      line: getNodeLine(call),
      recommendation:
        'Fetch in an effect with a dependency array or an event handler, or use a caching data-fetching library such as TanStack Query or SWR.',
    });
  }
  return findings;
}

/**
 * Wasteful runtime patterns in one JavaScript or TypeScript file: short polling with
 * `setInterval` or polling options, effects without a dependency array that fetch after every
 * render, and client components that fetch while rendering.
 */
export function analyzeResourceEfficiency(
  relativePath: string,
  content: string,
): ReadonlyArray<ResourceEfficiencyFinding> {
  const sourceFile = parseSourceFile(relativePath, content);
  if (sourceFile === undefined) return [];
  try {
    return [
      ...findShortPolling(sourceFile),
      ...findShortPollingOptions(sourceFile),
      ...findEffectsFetchingEveryRender(sourceFile),
      ...findFetchDuringRender(sourceFile),
    ].toSorted((left, right) => left.line - right.line);
  } finally {
    disposeSourceFile(sourceFile);
  }
}
