import path from 'node:path';
import { Node, SyntaxKind, type ParameterDeclaration, type SourceFile, type Type } from 'ts-morph';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type ProjectGraph,
} from '../../types';
import { disposeSourceFile, parseSourceFile } from '../../utils/astParser';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';
import { extractChangedLineRangesByFile, type LineRange } from '../../utils/unifiedDiff';

const componentExtensions = ['.tsx', '.jsx'] as const;

const propertyCountThreshold = 8;
const booleanPropertyThreshold = 4;
const propertyDrillingHopThreshold = 2;

const pascalCasePattern = /^[A-Z][A-Za-z0-9]*$/;
const booleanNamingPattern = /^(is|has|can|should|will|did|are)[A-Z]/;

interface ComponentCandidate {
  readonly name: string;
  readonly line: number;
  readonly parameter: ParameterDeclaration;
  readonly bodyNode: Node;
}

interface ComponentRecord {
  readonly filePath: string;
  readonly name: string;
  /** Maps a prop name to the child JSX tag name it's forwarded to unchanged. */
  readonly forwardsByProperty: ReadonlyMap<string, string>;
}

function isPascalCase(name: string): boolean {
  return pascalCasePattern.test(name);
}

function containsJsx(node: Node): boolean {
  return (
    node.getDescendantsOfKind(SyntaxKind.JsxElement).length > 0 ||
    node.getDescendantsOfKind(SyntaxKind.JsxSelfClosingElement).length > 0 ||
    node.getDescendantsOfKind(SyntaxKind.JsxFragment).length > 0
  );
}

/**
 * Finds top-level, single-parameter, PascalCase functions/arrow functions
 * whose body renders JSX — a reasonable proxy for "this is a component"
 * without requiring a real React type-checking setup.
 */
function findComponentFunctions(sourceFile: SourceFile): ReadonlyArray<ComponentCandidate> {
  const candidates: Array<ComponentCandidate> = [];

  for (const functionDeclaration of sourceFile.getFunctions()) {
    const name = functionDeclaration.getName();
    if (name === undefined || !isPascalCase(name)) continue;

    const [parameter, ...rest] = functionDeclaration.getParameters();
    if (parameter === undefined || rest.length > 0) continue;
    if (!containsJsx(functionDeclaration)) continue;

    candidates.push({
      name,
      line: functionDeclaration.getStartLineNumber(),
      parameter,
      bodyNode: functionDeclaration,
    });
  }

  for (const variableDeclaration of sourceFile.getVariableDeclarations()) {
    const name = variableDeclaration.getName();
    if (!isPascalCase(name)) continue;

    const initializer = variableDeclaration.getInitializer();
    if (initializer === undefined || !Node.isArrowFunction(initializer)) continue;

    const [parameter, ...rest] = initializer.getParameters();
    if (parameter === undefined || rest.length > 0) continue;
    if (!containsJsx(initializer)) continue;

    candidates.push({
      name,
      line: variableDeclaration.getStartLineNumber(),
      parameter,
      bodyNode: initializer,
    });
  }

  return candidates;
}

/**
 * Prop names for a component's single props parameter — from the destructuring
 * pattern when destructured (`{ foo, bar }`), otherwise from the resolved
 * type's own properties (`props: WidgetProps`).
 */
function extractPropertyNames(parameter: ParameterDeclaration): ReadonlyArray<string> {
  const nameNode = parameter.getNameNode();
  if (Node.isObjectBindingPattern(nameNode)) {
    const names: Array<string> = [];
    for (const element of nameNode.getElements()) {
      if (element.getDotDotDotToken() !== undefined) continue;
      names.push(element.getName());
    }
    return names;
  }

  return parameter
    .getType()
    .getProperties()
    .map((property) => property.getName());
}

function isBooleanIshType(type: Type): boolean {
  if (type.isBoolean() || type.isBooleanLiteral()) return true;
  if (!type.isUnion()) return false;

  const unionTypes = type.getUnionTypes();
  const hasBoolean = unionTypes.some(
    (memberType) => memberType.isBoolean() || memberType.isBooleanLiteral(),
  );
  const isBooleanOrUndefinedOnly = unionTypes.every(
    (memberType) =>
      memberType.isBoolean() || memberType.isBooleanLiteral() || memberType.isUndefined(),
  );
  return hasBoolean && isBooleanOrUndefinedOnly;
}

/**
 * Resolves each prop name's declared type (when available) to decide whether
 * it's boolean-shaped. Falls back to an `is`/`has`/`can`/... naming
 * convention when no type information can be resolved (untyped JS props).
 */
function extractBooleanPropertyNames(
  parameter: ParameterDeclaration,
  propertyNames: ReadonlyArray<string>,
): ReadonlyArray<string> {
  const properties = parameter.getType().getProperties();
  if (properties.length === 0) {
    return propertyNames.filter((name) => booleanNamingPattern.test(name));
  }

  const booleanPropertyNames = new Set<string>();
  for (const property of properties) {
    if (isBooleanIshType(property.getTypeAtLocation(parameter))) {
      booleanPropertyNames.add(property.getName());
    }
  }

  return propertyNames.filter((name) => booleanPropertyNames.has(name));
}

function buildComponentIssues(
  componentName: string,
  filePath: string,
  line: number,
  propertyNames: ReadonlyArray<string>,
  booleanPropertyNames: ReadonlyArray<string>,
): ReadonlyArray<AuditIssue> {
  const issues: Array<AuditIssue> = [];

  if (propertyNames.length > propertyCountThreshold) {
    issues.push({
      severity: 'low',
      confidence: 'medium',
      message: `Component '${componentName}' has ${propertyNames.length.toString()} props`,
      filePath,
      line,
      recommendation:
        'Group related props into a single object, split this component into smaller ones, or use composition (children) instead of a wide prop surface.',
    });
  }

  if (booleanPropertyNames.length >= booleanPropertyThreshold) {
    issues.push({
      severity: 'low',
      confidence: 'medium',
      message: `Component '${componentName}' has ${booleanPropertyNames.length.toString()} boolean props (${booleanPropertyNames.join(', ')}) — likely a boolean-prop explosion`,
      filePath,
      line,
      recommendation:
        'Replace multiple boolean flags with a single variant/union prop (e.g. `variant: "primary" | "secondary"`) to avoid combinatorial state and mutually-exclusive-flag bugs.',
    });
  }

  return issues;
}

function getEnclosingJsxTagName(attribute: Node): string | undefined {
  const openingElement = attribute.getFirstAncestorByKind(SyntaxKind.JsxOpeningElement);
  if (openingElement !== undefined) return openingElement.getTagNameNode().getText();

  const selfClosingElement = attribute.getFirstAncestorByKind(SyntaxKind.JsxSelfClosingElement);
  if (selfClosingElement !== undefined) return selfClosingElement.getTagNameNode().getText();

  return undefined;
}

/**
 * Finds, for each of a component's own props, whether it's forwarded
 * unchanged (`<Child foo={foo} />`) to a single PascalCase (component) JSX
 * child — the passthrough pattern prop-drilling chains are built from.
 */
function findForwardingEdges(
  bodyNode: Node,
  ownPropertyNames: ReadonlyArray<string>,
): ReadonlyMap<string, string> {
  const ownPropertyNameSet = new Set(ownPropertyNames);
  const forwardsByProperty = new Map<string, string>();

  for (const attribute of bodyNode.getDescendantsOfKind(SyntaxKind.JsxAttribute)) {
    const attributeName = attribute.getNameNode().getText();
    if (!ownPropertyNameSet.has(attributeName) || forwardsByProperty.has(attributeName)) continue;

    const initializer = attribute.getInitializer();
    if (initializer === undefined || !Node.isJsxExpression(initializer)) continue;

    const expression = initializer.getExpression();
    if (expression === undefined || !Node.isIdentifier(expression)) continue;
    if (expression.getText() !== attributeName) continue;

    const tagName = getEnclosingJsxTagName(attribute);
    if (tagName === undefined || !isPascalCase(tagName)) continue;

    forwardsByProperty.set(attributeName, tagName);
  }

  return forwardsByProperty;
}

interface ComponentKeyRef {
  readonly filePath: string;
  readonly name: string;
}

function componentKey(reference: ComponentKeyRef): string {
  return `${reference.filePath}#${reference.name}`;
}

function resolveForwardTarget(
  graph: ProjectGraph,
  filePath: string,
  tagName: string,
): ComponentKeyRef | undefined {
  const module = graph.modules.get(filePath);
  if (module === undefined) return undefined;

  for (const importEntry of module.imports) {
    if (importEntry.importedNames.includes(tagName)) {
      return { filePath: importEntry.resolvedPath, name: tagName };
    }
  }

  if (module.exports.some((exportEntry) => exportEntry.name === tagName)) {
    return { filePath, name: tagName };
  }

  return undefined;
}

function followForwardingChain(
  componentsByKey: ReadonlyMap<string, ComponentRecord>,
  graph: ProjectGraph,
  startKey: string,
  propertyName: string,
): ReadonlyArray<string> {
  const chain: Array<string> = [startKey];
  const visited = new Set<string>([startKey]);
  let currentKey = startKey;

  for (;;) {
    const current = componentsByKey.get(currentKey);
    if (current === undefined) break;

    const tagName = current.forwardsByProperty.get(propertyName);
    if (tagName === undefined) break;

    const target = resolveForwardTarget(graph, current.filePath, tagName);
    if (target === undefined) break;

    const targetKey = componentKey(target);
    if (visited.has(targetKey)) break;

    visited.add(targetKey);
    chain.push(targetKey);
    currentKey = targetKey;
  }

  return chain;
}

/**
 * Flags props threaded unchanged through several intermediate components
 * (project-wide, using the shared import graph to follow forwarding across
 * files) — a common prop-drilling smell that context/composition would avoid.
 */
function detectPropertyDrilling(
  components: ReadonlyArray<ComponentRecord>,
  graph: ProjectGraph,
): ReadonlyArray<AuditIssue> {
  const componentsByKey = new Map<string, ComponentRecord>();
  for (const component of components) {
    componentsByKey.set(componentKey(component), component);
  }

  const forwardTargets = new Set<string>();
  for (const component of components) {
    for (const [propertyName, tagName] of component.forwardsByProperty) {
      const target = resolveForwardTarget(graph, component.filePath, tagName);
      if (target === undefined) continue;
      forwardTargets.add(`${componentKey(target)}::${propertyName}`);
    }
  }

  const issues: Array<AuditIssue> = [];
  const reportedChains = new Set<string>();

  for (const component of components) {
    const startKey = componentKey(component);

    for (const propertyName of component.forwardsByProperty.keys()) {
      if (forwardTargets.has(`${startKey}::${propertyName}`)) continue;

      const chain = followForwardingChain(componentsByKey, graph, startKey, propertyName);
      const hopCount = chain.length - 1;
      if (hopCount < propertyDrillingHopThreshold) continue;

      const chainKey = `${chain.join('->')}::${propertyName}`;
      if (reportedChains.has(chainKey)) continue;
      reportedChains.add(chainKey);

      const componentNames = chain.map((key) => key.split('#')[1] ?? key);
      issues.push({
        severity: 'low',
        confidence: 'low',
        message: `Prop '${propertyName}' is drilled unchanged through ${hopCount.toString()} component(s): ${componentNames.join(' -> ')}`,
        filePath: component.filePath,
        recommendation:
          'Consider React context, composition (children/render props), or a state management library instead of threading this prop through components that never use it directly.',
      });
    }
  }

  return issues;
}

async function getChangedRangesByFile(
  context: AuditContext,
): Promise<ReadonlyMap<string, ReadonlyArray<LineRange>>> {
  try {
    const diff = await context.getDiff();
    const gitRoot = context.monorepoRoot ?? context.projectRoot;
    const rangesByAbsolutePath = new Map<string, ReadonlyArray<LineRange>>();
    for (const [filePath, ranges] of extractChangedLineRangesByFile(diff)) {
      rangesByAbsolutePath.set(path.resolve(gitRoot, filePath), ranges);
    }
    return rangesByAbsolutePath;
  } catch {
    return new Map();
  }
}

function filterIssuesToChangedRanges(
  issues: ReadonlyArray<AuditIssue>,
  changedRangesByFile: ReadonlyMap<string, ReadonlyArray<LineRange>>,
  projectRoot: string,
): ReadonlyArray<AuditIssue> {
  return issues.filter((issue) => {
    const { line, filePath } = issue;
    if (line === undefined || filePath === undefined) return false;
    const ranges = changedRangesByFile.get(path.resolve(projectRoot, filePath));
    if (!ranges) return false;
    return ranges.some((range) => line >= range.start && line <= range.end);
  });
}

function calculateComponentApiScore(
  issues: ReadonlyArray<AuditIssue>,
  componentCount: number,
): number {
  const normalizedComponentCount = Math.max(1, componentCount);
  const rawDeduction = issues.reduce(
    (sum, issue) => sum + (issue.severity === 'medium' ? 5 : 3),
    0,
  );
  const densityFactor = Math.min(rawDeduction, rawDeduction / (normalizedComponentCount / 10));
  return Math.max(0, Math.round(100 - densityFactor));
}

export class ComponentApiDesignQualityAspect implements AuditAspect {
  public readonly id = 'component-api-design-quality' as AspectId;
  public readonly name = 'Component API Design Quality';

  public async run(context: AuditContext): Promise<AspectResult> {
    const gitignoreFilter = await createGitignoreFilter(context);
    const componentFiles = await filterSourceFiles(context, gitignoreFilter, [
      ...componentExtensions,
    ]);

    if (componentFiles.length === 0) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 100,
        summary: 'No component files detected — skipping component API design checks.',
        details: 'No .tsx or .jsx files were found in the project.',
        issues: [],
      };
    }

    const changedRangesByFile = context.isPullRequestMode
      ? await getChangedRangesByFile(context)
      : undefined;

    const perComponentIssues: Array<AuditIssue> = [];
    const componentRecords: Array<ComponentRecord> = [];
    let componentCount = 0;

    for (const file of componentFiles) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        const sourceFile = parseSourceFile(relativePath, content);
        if (!sourceFile) continue;

        try {
          for (const candidate of findComponentFunctions(sourceFile)) {
            const propertyNames = extractPropertyNames(candidate.parameter);
            if (propertyNames.length === 0) continue;

            componentCount += 1;
            const booleanPropertyNames = extractBooleanPropertyNames(
              candidate.parameter,
              propertyNames,
            );
            perComponentIssues.push(
              ...buildComponentIssues(
                candidate.name,
                relativePath,
                candidate.line,
                propertyNames,
                booleanPropertyNames,
              ),
            );

            componentRecords.push({
              filePath: relativePath,
              name: candidate.name,
              forwardsByProperty: findForwardingEdges(candidate.bodyNode, propertyNames),
            });
          }
        } finally {
          disposeSourceFile(sourceFile);
        }
      } catch {
        // Ignore read/parse errors
      }
    }

    const scopedPerComponentIssues = changedRangesByFile
      ? filterIssuesToChangedRanges(perComponentIssues, changedRangesByFile, context.projectRoot)
      : perComponentIssues;

    // Prop-drilling is a whole-project, cross-file heuristic (it follows
    // forwarding chains across the import graph), so — like other holistic
    // checks in this codebase — it only runs outside PR mode.
    const propertyDrillingIssues = context.isPullRequestMode
      ? []
      : detectPropertyDrilling(componentRecords, await context.getProjectGraph());

    const allIssues = [...scopedPerComponentIssues, ...propertyDrillingIssues];
    const score = calculateComponentApiScore(allIssues, componentCount);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        allIssues.length > 0
          ? `Found ${allIssues.length.toString()} component API design issue(s).`
          : 'No component API design issues found.',
      details: `Scanned ${componentCount.toString()} component(s) across ${componentFiles.length.toString()} file(s) for prop count, boolean-prop explosion, and prop-drilling.`,
      issues: allIssues,
    };
  }
}
