import {
  type CallExpression,
  type NewExpression,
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

/** `node` without the parentheses and runtime-transparent type assertions around it. */
function withoutWrappers(node: Node | undefined): Node | undefined {
  let inner = node;
  while (
    Node.isParenthesizedExpression(inner) ||
    Node.isAsExpression(inner) ||
    Node.isSatisfiesExpression(inner) ||
    Node.isTypeAssertion(inner) ||
    Node.isNonNullExpression(inner)
  ) {
    inner = inner.getExpression();
  }
  return inner;
}

/**
 * Whether a call is an array or promise method that runs its callback arguments
 * (`items.map(...)`, `.then(...)`). A standalone function of the same name may not.
 */
function isExecutingMethodCall(call: CallExpression): boolean {
  const callee = call.getExpression();
  return Node.isPropertyAccessExpression(callee) && executingCalleeNames.has(callee.getName());
}

/**
 * The arguments an executing method runs as callbacks: the first (`map(callback, thisArgument)`,
 * `reduce(callback, initialValue)`), and for `.then` also the second (the rejection handler).
 */
function executedCallbackArguments(call: CallExpression): ReadonlyArray<Node> {
  return call.getArguments().slice(0, calleeName(call) === 'then' ? 2 : 1);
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

/** Whether an effect's dependency argument is omitted or statically `undefined` (`void 0`). */
function isMissingDependencies(dependencies: Node | undefined): boolean {
  if (dependencies === undefined || Node.isVoidExpression(dependencies)) return true;
  return (
    Node.isIdentifier(dependencies) &&
    dependencies.getText() === 'undefined' &&
    resolveDeclaration(dependencies) === undefined
  );
}

/** Whether `argument` is the executor of `new Promise(...)`, which runs synchronously. */
function isPromiseExecutor(expression: NewExpression, argument: Node): boolean {
  const constructor = expression.getExpression();
  return (
    Node.isIdentifier(constructor) &&
    constructor.getText() === 'Promise' &&
    resolveDeclaration(constructor) === undefined &&
    expression.getArguments()[0] === argument
  );
}

/**
 * Whether `argument` is the callback of a `useMemo` without dependencies, which React runs
 * during every render. With dependencies the memoized value is only recomputed when they change.
 */
function isUnmemoizedUseMemo(call: CallExpression, argument: Node): boolean {
  const [callback, dependencies] = call.getArguments();
  return (
    calleeName(call) === 'useMemo' && callback === argument && isMissingDependencies(dependencies)
  );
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
  if (Node.isNewExpression(parent)) return isPromiseExecutor(parent, outer);
  if (!Node.isCallExpression(parent)) return false;
  if (parent.getExpression() === outer) return true;
  if (isExecutingMethodCall(parent)) return executedCallbackArguments(parent).includes(outer);
  return isUnmemoizedUseMemo(parent, outer);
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

/** Whether a variable initializer obtains a network API: `require('axios')`, `window.fetch`. */
function isNetworkSource(initializer: Node | undefined): boolean {
  const source = withoutWrappers(initializer);
  if (Node.isCallExpression(source)) {
    const callee = source.getExpression();
    if (Node.isIdentifier(callee) && callee.getText() === 'require') return true;
    // A bound network API (`window.fetch.bind(window)`) is still one.
    return isNetworkSource(
      Node.isPropertyAccessExpression(callee) ? callee.getExpression() : undefined,
    );
  }
  if (Node.isAwaitExpression(source)) return isNetworkSource(source.getExpression());
  if (Node.isPropertyAccessExpression(source)) {
    if (source.getName() === 'bind') return isNetworkSource(source.getExpression());
    const target = source.getExpression().getText();
    return (target === 'window' || target === 'globalThis') && source.getName() === 'fetch';
  }
  return Node.isIdentifier(source) && networkFunctionNames.has(source.getText());
}

/**
 * Whether an identifier named like a network API, such as fetch or axios, refers to one: a
 * global or an import, a parameter (an injected fetch), a destructured binding, or a variable
 * obtaining one. A same-file function of that name is judged by its body, and a variable holding
 * anything else, such as a bound Map getter, is no network API.
 */
function isNetworkBinding(identifier: Node): boolean {
  const declaration = resolveDeclaration(identifier);
  if (declaration === undefined || Node.isParameterDeclaration(declaration)) return true;
  if (Node.isBindingElement(declaration)) return true;
  if (!Node.isVariableDeclaration(declaration)) return false;
  if (resolveFunction(identifier) !== undefined) return false;
  return isNetworkSource(declaration.getInitializer());
}

/**
 * Whether a call makes a network request by itself: `fetch()`, `axios.get()`, `this.http.get()`.
 */
function isNetworkCall(call: CallExpression): boolean {
  const callee = call.getExpression();
  if (Node.isIdentifier(callee)) {
    return networkFunctionNames.has(callee.getText()) && isNetworkBinding(callee);
  }
  if (!Node.isPropertyAccessExpression(callee)) return false;
  const target = callee.getExpression();
  const targetName = Node.isPropertyAccessExpression(target) ? target.getName() : target.getText();
  if (targetName === 'window' || targetName === 'globalThis') return callee.getName() === 'fetch';
  return networkClientNames.has(targetName) && requestMethodNames.has(callee.getName());
}

/** The same-file function a call runs, when it calls one by name. */
function calledFunction(call: CallExpression): Node | undefined {
  const callee = call.getExpression();
  return Node.isIdentifier(callee) ? resolveFunction(callee) : undefined;
}

/**
 * The same-file functions a call runs: the function it calls by name, and named callbacks it
 * passes to an array or promise method (`[1].forEach(refresh)`) or to a `useMemo` without
 * dependencies (`useMemo(load)`).
 */
function invokedFunctions(call: CallExpression): ReadonlyArray<Node> {
  const functions: Array<Node> = [];
  const target = calledFunction(call);
  if (target !== undefined) functions.push(target);
  const [firstArgument] = call.getArguments();
  let callbacks: ReadonlyArray<Node> = [];
  if (isExecutingMethodCall(call)) {
    callbacks = executedCallbackArguments(call);
  } else if (firstArgument !== undefined && isUnmemoizedUseMemo(call, firstArgument)) {
    callbacks = [firstArgument];
  }
  for (const argument of callbacks) {
    const unwrapped = withoutWrappers(argument);
    const callback = Node.isIdentifier(unwrapped) ? resolveFunction(unwrapped) : undefined;
    if (callback !== undefined) functions.push(callback);
  }
  return functions;
}

/**
 * Whether running a function makes a network request: a network call that runs with it, or a
 * same-file function it runs (followed up to {@link maximumCallDepth} levels).
 */
function makesNetworkRequest(scope: Node, depth = maximumCallDepth): boolean {
  const calls = executedCalls(scope);
  if (calls.some((call) => isNetworkCall(call))) return true;
  if (depth === 0) return false;
  return calls.some((call) =>
    invokedFunctions(call).some(
      (target) => target !== scope && makesNetworkRequest(target, depth - 1),
    ),
  );
}

/** Whether a call makes a network request itself or through the same-file functions it runs. */
function startsNetworkRequest(call: CallExpression, caller: Node): boolean {
  return (
    isNetworkCall(call) ||
    invokedFunctions(call).some((target) => target !== caller && makesNetworkRequest(target))
  );
}

/** A callback argument as a function node: inline, or a same-file function passed by name. */
function callbackFunction(wrappedArgument: Node | undefined): Node | undefined {
  const argument = withoutWrappers(wrappedArgument);
  if (Node.isArrowFunction(argument) || Node.isFunctionExpression(argument)) return argument;
  return Node.isIdentifier(argument) ? resolveFunction(argument) : undefined;
}

/**
 * The value of a constant number expression in milliseconds: a literal, a product or sum of
 * them (`5 * 1000`), or a same-file `const` holding one; parentheses and type assertions
 * (`1000 as const`) are looked through.
 */
function constantMilliseconds(
  wrappedNode: Node | undefined,
  depth = maximumCallDepth,
): number | undefined {
  const node = withoutWrappers(wrappedNode);
  if (Node.isNumericLiteral(node)) return node.getLiteralValue();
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
    const [callbackArgument, dependencies] = call.getArguments();
    if (!effectHookNames.has(hook) || !isMissingDependencies(dependencies)) continue;
    const callback = callbackFunction(callbackArgument);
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

/** Whether a function renders JSX itself, not only in a nested function it creates. */
function returnsJsx(component: Node): boolean {
  return [
    ...component.getDescendantsOfKind(SyntaxKind.JsxElement),
    ...component.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement),
    ...component.getDescendantsOfKind(SyntaxKind.JsxFragment),
  ].some((jsx) => runsWith(jsx, component));
}

/** React's component wrappers, whose callback is the component (`memo(() => ...)`). */
const componentWrapperNames: ReadonlySet<string> = new Set(['memo', 'forwardRef']);

/** The synchronous function a `memo`/`forwardRef` call wraps, possibly nested (`memo(forwardRef(...))`). */
function wrappedComponent(call: CallExpression): Node | undefined {
  if (!componentWrapperNames.has(calleeName(call))) return undefined;
  const [argument] = call.getArguments();
  if (Node.isCallExpression(argument)) return wrappedComponent(argument);
  const isFunction = Node.isArrowFunction(argument) || Node.isFunctionExpression(argument);
  return isFunction && !argument.isAsync() ? argument : undefined;
}

function isComponentName(name: string | undefined): boolean {
  return name !== undefined && /^[A-Z]/u.test(name);
}

/**
 * Synchronous (client) component functions rendering JSX: PascalCase functions that are not
 * `async`, and the callbacks of `memo`/`forwardRef`.
 */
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
  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    const wrapped = wrappedComponent(call);
    if (wrapped !== undefined && !components.includes(wrapped)) components.push(wrapped);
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
