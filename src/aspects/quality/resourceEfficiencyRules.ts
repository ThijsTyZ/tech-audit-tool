import {
  type CallExpression,
  Node,
  type SourceFile,
  SyntaxKind,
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

/** HTTP clients whose methods make a network request (`axios.get`, `this.http.get`). */
const networkClientNames: ReadonlySet<string> = new Set([
  'axios',
  'ky',
  'got',
  'http',
  'httpClient',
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
  return networkClientNames.has(targetName);
}

/** The body of a function declared in the file under `name`, by declaration or `const` binding. */
function functionNamed(sourceFile: SourceFile, name: string): Node | undefined {
  const declaration = sourceFile
    .getDescendantsOfKind(SyntaxKind.FunctionDeclaration)
    .find((candidate) => candidate.getName() === name);
  if (declaration !== undefined) return declaration;
  const initializer = sourceFile
    .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
    .find((candidate) => candidate.getName() === name)
    ?.getInitializer();
  return Node.isArrowFunction(initializer) || Node.isFunctionExpression(initializer)
    ? initializer
    : undefined;
}

/**
 * Whether running `node` makes a network request: a network call inside it, or inside a
 * same-file function it calls (followed up to {@link maximumCallDepth} levels).
 */
function makesNetworkRequest(node: Node, depth = maximumCallDepth): boolean {
  const calls = node.getDescendantsOfKind(SyntaxKind.CallExpression);
  if (calls.some((call) => isNetworkCall(call))) return true;
  if (depth === 0) return false;
  return calls.some((call) => {
    const callee = call.getExpression();
    if (!Node.isIdentifier(callee)) return false;
    const target = functionNamed(node.getSourceFile(), callee.getText());
    return target !== undefined && target !== node && makesNetworkRequest(target, depth - 1);
  });
}

/** A callback argument as a function node: inline, or a same-file function passed by name. */
function callbackFunction(argument: Node | undefined): Node | undefined {
  if (Node.isArrowFunction(argument) || Node.isFunctionExpression(argument)) return argument;
  if (Node.isIdentifier(argument))
    return functionNamed(argument.getSourceFile(), argument.getText());
  return undefined;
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
  if (Node.isParenthesizedExpression(node))
    return constantMilliseconds(node.getExpression(), depth);
  if (Node.isBinaryExpression(node)) {
    const left = constantMilliseconds(node.getLeft(), depth);
    const right = constantMilliseconds(node.getRight(), depth);
    if (left === undefined || right === undefined) return undefined;
    const operator = node.getOperatorToken().getKind();
    if (operator === SyntaxKind.AsteriskToken) return left * right;
    return operator === SyntaxKind.PlusToken ? left + right : undefined;
  }
  if (Node.isIdentifier(node) && depth > 0) {
    const declaration = node
      .getSourceFile()
      .getDescendantsOfKind(SyntaxKind.VariableDeclaration)
      .find((candidate) => candidate.getName() === node.getText());
    const isConstant =
      declaration?.getVariableStatement()?.getDeclarationKind() === VariableDeclarationKind.Const;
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
    const delay = constantMilliseconds(delayArgument);
    const callback = callbackFunction(callbackArgument);
    if (!isShortInterval(delay) || callback === undefined || !makesNetworkRequest(callback)) {
      continue;
    }
    findings.push({
      severity: 'medium',
      message: `setInterval makes a network request every ${delay.toString()} ms (short polling)`,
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

function isFunctionBoundary(node: Node): boolean {
  return (
    Node.isArrowFunction(node) ||
    Node.isFunctionExpression(node) ||
    Node.isFunctionDeclaration(node) ||
    Node.isMethodDeclaration(node)
  );
}

/** Whether a call runs while its component function itself runs, not in a nested callback. */
function runsDuringRender(call: Node, component: Node): boolean {
  let node = call.getParent();
  while (node !== undefined && node !== component) {
    if (isFunctionBoundary(node)) return false;
    node = node.getParent();
  }
  return node === component;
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
 * Network requests a client component starts while rendering: each render (and each re-render)
 * sends the request again. Async server components fetch while rendering by design.
 */
function findFetchDuringRender(sourceFile: SourceFile): Array<ResourceEfficiencyFinding> {
  const findings: Array<ResourceEfficiencyFinding> = [];
  for (const component of clientComponents(sourceFile)) {
    const call = component
      .getDescendantsOfKind(SyntaxKind.CallExpression)
      .find((candidate) => isNetworkCall(candidate) && runsDuringRender(candidate, component));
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
