import path from 'node:path';
import {
  Node,
  SyntaxKind,
  type ObjectBindingPattern,
  type ParameterDeclaration,
  type SourceFile,
} from 'ts-morph';

import {
  type AspectCacheInput,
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

/** Where a component/type import's local binding actually resolves to. */
interface ImportBinding {
  readonly resolvedPath: string;
  readonly exportedName: string;
}

interface ResolvedTypeMember {
  readonly name: string;
  readonly isBoolean: boolean;
  readonly line: number;
}

interface ResolvedPropsType {
  readonly members: ReadonlyArray<ResolvedTypeMember>;
  /**
   * Lines, in the file currently being analyzed, whose edit should count as
   * touching this props shape for PR-mode scoping. Empty when the type is
   * declared in a different file (that file's own diff governs its lines).
   */
  readonly relevantLines: ReadonlyArray<number>;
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

function extractDestructuredPropertyNames(pattern: ObjectBindingPattern): ReadonlyArray<string> {
  const names: Array<string> = [];
  for (const element of pattern.getElements()) {
    if (element.getDotDotDotToken() !== undefined) continue;
    names.push(element.getName());
  }
  return names;
}

function isBooleanTypePart(part: string): boolean {
  return ['boolean', 'true', 'false'].includes(part);
}

function isBooleanTypeNode(typeNode: Node | undefined): boolean {
  if (typeNode === undefined) return false;

  const parts = typeNode
    .getText()
    .split('|')
    .map((part) => part.trim());

  const hasBoolean = parts.some((part) => isBooleanTypePart(part));
  const isBooleanOrUndefinedOnly = parts.every(
    (part) => isBooleanTypePart(part) || part === 'undefined',
  );
  return hasBoolean && isBooleanOrUndefinedOnly;
}

function membersFromTypeLiteral(typeLiteral: Node): ReadonlyArray<ResolvedTypeMember> {
  const members: Array<ResolvedTypeMember> = [];
  if (!Node.isTypeLiteral(typeLiteral)) return members;

  for (const member of typeLiteral.getMembers()) {
    if (!Node.isPropertySignature(member)) continue;
    members.push({
      name: member.getName(),
      isBoolean: isBooleanTypeNode(member.getTypeNode()),
      line: member.getStartLineNumber(),
    });
  }
  return members;
}

/** Resolves a named type (interface or `type X = { ... }`) declared within `sourceFile` itself. */
function findLocalNamedType(
  sourceFile: SourceFile,
  typeName: string,
):
  | { readonly members: ReadonlyArray<ResolvedTypeMember>; readonly declarationLine: number }
  | undefined {
  const interfaceDeclaration = sourceFile.getInterface(typeName);
  if (interfaceDeclaration !== undefined) {
    const members: Array<ResolvedTypeMember> = [];
    for (const member of interfaceDeclaration.getMembers()) {
      if (!Node.isPropertySignature(member)) continue;
      members.push({
        name: member.getName(),
        isBoolean: isBooleanTypeNode(member.getTypeNode()),
        line: member.getStartLineNumber(),
      });
    }
    return { members, declarationLine: interfaceDeclaration.getStartLineNumber() };
  }

  const typeAlias = sourceFile.getTypeAlias(typeName);
  if (typeAlias !== undefined) {
    const aliasedTypeNode = typeAlias.getTypeNode();
    if (aliasedTypeNode !== undefined && Node.isTypeLiteral(aliasedTypeNode)) {
      return {
        members: membersFromTypeLiteral(aliasedTypeNode),
        declarationLine: typeAlias.getStartLineNumber(),
      };
    }
  }

  return undefined;
}

/**
 * Resolves a named type imported from another project file by reading and
 * parsing that file directly — the shared, isolated per-file `ts-morph`
 * project used by this aspect has dependency resolution disabled, so the
 * type checker alone can't see across files (`getType()` returns `any` for
 * an imported props type).
 */
async function resolveImportedTypeMembers(
  context: AuditContext,
  graph: ProjectGraph,
  relativePath: string,
  typeName: string,
): Promise<ReadonlyArray<ResolvedTypeMember> | undefined> {
  const module = graph.modules.get(relativePath);
  if (module === undefined) return undefined;

  const importEntry = module.imports.find((entry) => entry.importedNames.includes(typeName));
  if (importEntry === undefined) return undefined;

  let importedContent: string;
  try {
    importedContent = await context.readFile(importEntry.resolvedPath);
  } catch {
    return undefined;
  }

  const importedSourceFile = parseSourceFile(importEntry.resolvedPath, importedContent);
  if (importedSourceFile === undefined) return undefined;

  try {
    return findLocalNamedType(importedSourceFile, typeName)?.members;
  } finally {
    disposeSourceFile(importedSourceFile);
  }
}

/**
 * Resolves a component's props parameter to its member shape — from an
 * inline type literal, a same-file interface/type alias, or (falling back)
 * one imported from another project file.
 */
async function resolvePropsTypeMembers(
  context: AuditContext,
  graph: ProjectGraph,
  sourceFile: SourceFile,
  relativePath: string,
  parameter: ParameterDeclaration,
): Promise<ResolvedPropsType | undefined> {
  const typeNode = parameter.getTypeNode();
  if (typeNode === undefined) return undefined;

  if (Node.isTypeLiteral(typeNode)) {
    const members = membersFromTypeLiteral(typeNode);
    return { members, relevantLines: members.map((member) => member.line) };
  }

  if (Node.isTypeReference(typeNode)) {
    const typeName = typeNode.getTypeName().getText();

    const local = findLocalNamedType(sourceFile, typeName);
    if (local !== undefined) {
      return {
        members: local.members,
        relevantLines: [local.declarationLine, ...local.members.map((member) => member.line)],
      };
    }

    const importedMembers = await resolveImportedTypeMembers(
      context,
      graph,
      relativePath,
      typeName,
    );
    if (importedMembers !== undefined) {
      return { members: importedMembers, relevantLines: [] };
    }
  }

  return undefined;
}

function resolveBooleanPropertyNames(
  propertyNames: ReadonlyArray<string>,
  resolvedProps: ResolvedPropsType | undefined,
): ReadonlyArray<string> {
  if (resolvedProps === undefined || resolvedProps.members.length === 0) {
    return propertyNames.filter((name) => booleanNamingPattern.test(name));
  }

  const booleanNames = new Set(
    resolvedProps.members.filter((member) => member.isBoolean).map((member) => member.name),
  );
  return propertyNames.filter((name) => booleanNames.has(name));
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
 * unchanged to a single PascalCase (component) JSX child — either as a bare
 * identifier (`<Child foo={foo} />`, destructured props) or as a member
 * access on the props parameter itself (`<Child foo={props.foo} />`,
 * non-destructured props) — the passthrough pattern prop-drilling chains
 * are built from.
 */
function findForwardingEdges(
  bodyNode: Node,
  ownPropertyNames: ReadonlyArray<string>,
  propsParameterName: string | undefined,
): ReadonlyMap<string, string> {
  const ownPropertyNameSet = new Set(ownPropertyNames);
  const forwardsByProperty = new Map<string, string>();

  for (const attribute of bodyNode.getDescendantsOfKind(SyntaxKind.JsxAttribute)) {
    const attributeName = attribute.getNameNode().getText();
    if (!ownPropertyNameSet.has(attributeName) || forwardsByProperty.has(attributeName)) continue;

    const initializer = attribute.getInitializer();
    if (initializer === undefined || !Node.isJsxExpression(initializer)) continue;

    const expression = initializer.getExpression();
    if (expression === undefined) continue;

    const isDirectIdentifierMatch =
      Node.isIdentifier(expression) && expression.getText() === attributeName;
    const isPropertyAccessMatch =
      propsParameterName !== undefined &&
      Node.isPropertyAccessExpression(expression) &&
      expression.getExpression().getText() === propsParameterName &&
      expression.getName() === attributeName;

    if (!isDirectIdentifierMatch && !isPropertyAccessMatch) continue;

    const tagName = getEnclosingJsxTagName(attribute);
    if (tagName === undefined || !isPascalCase(tagName)) continue;

    forwardsByProperty.set(attributeName, tagName);
  }

  return forwardsByProperty;
}

/**
 * Resolves a default import's local declared name — e.g. `Button`, whether
 * it was declared as a named default-exported function or assigned to a
 * variable and exported separately — by reading and parsing the target file.
 * The project graph collapses every default export to the literal name
 * `'default'`, which can't be matched back against a component's own
 * declared name.
 */
async function resolveDefaultExportLocalName(
  context: AuditContext,
  resolvedPath: string,
): Promise<string | undefined> {
  let content: string;
  try {
    content = await context.readFile(resolvedPath);
  } catch {
    return undefined;
  }

  const targetSourceFile = parseSourceFile(resolvedPath, content);
  if (targetSourceFile === undefined) return undefined;

  try {
    const symbol = targetSourceFile.getDefaultExportSymbol();
    const [declaration] = symbol?.getDeclarations() ?? [];
    if (declaration === undefined) return undefined;

    if (Node.isExportAssignment(declaration)) {
      const expression = declaration.getExpression();
      return Node.isIdentifier(expression) ? expression.getText() : undefined;
    }

    if (Node.isFunctionDeclaration(declaration) || Node.isClassDeclaration(declaration)) {
      return declaration.getName();
    }

    return undefined;
  } finally {
    disposeSourceFile(targetSourceFile);
  }
}

/**
 * Maps each of a file's imported local JSX identifiers (default, named, or
 * aliased named imports) to the file/name they actually resolve to. The
 * project graph alone isn't enough here: it records a default import's
 * source name as the literal string `'default'` and a named import's source
 * name as its *original* (pre-`as`) export name — neither matches the local
 * JSX tag name for a default or aliased import.
 */
async function buildLocalImportBindings(
  context: AuditContext,
  sourceFile: SourceFile,
  graph: ProjectGraph,
  relativePath: string,
): Promise<ReadonlyMap<string, ImportBinding>> {
  const module = graph.modules.get(relativePath);
  if (module === undefined) return new Map();

  const resolvedPathBySpecifier = new Map<string, string>();
  for (const importEntry of module.imports) {
    resolvedPathBySpecifier.set(importEntry.specifier, importEntry.resolvedPath);
  }

  const bindings = new Map<string, ImportBinding>();

  for (const importDeclaration of sourceFile.getImportDeclarations()) {
    const specifier = importDeclaration.getModuleSpecifierValue();
    const resolvedPath = resolvedPathBySpecifier.get(specifier);
    if (resolvedPath === undefined) continue;

    const defaultImport = importDeclaration.getDefaultImport();
    if (defaultImport !== undefined) {
      const exportedName = await resolveDefaultExportLocalName(context, resolvedPath);
      if (exportedName !== undefined) {
        bindings.set(defaultImport.getText(), { resolvedPath, exportedName });
      }
    }

    for (const namedImport of importDeclaration.getNamedImports()) {
      const exportedName = namedImport.getName();
      const localName = namedImport.getAliasNode()?.getText() ?? exportedName;
      bindings.set(localName, { resolvedPath, exportedName });
    }
  }

  return bindings;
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
  importBindingsByFile: ReadonlyMap<string, ReadonlyMap<string, ImportBinding>>,
  filePath: string,
  tagName: string,
): ComponentKeyRef | undefined {
  const binding = importBindingsByFile.get(filePath)?.get(tagName);
  if (binding !== undefined) {
    return { filePath: binding.resolvedPath, name: binding.exportedName };
  }

  const module = graph.modules.get(filePath);
  if (module?.exports.some((exportEntry) => exportEntry.name === tagName)) {
    return { filePath, name: tagName };
  }

  return undefined;
}

function followForwardingChain(
  componentsByKey: ReadonlyMap<string, ComponentRecord>,
  graph: ProjectGraph,
  importBindingsByFile: ReadonlyMap<string, ReadonlyMap<string, ImportBinding>>,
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

    const target = resolveForwardTarget(graph, importBindingsByFile, current.filePath, tagName);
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
  importBindingsByFile: ReadonlyMap<string, ReadonlyMap<string, ImportBinding>>,
): ReadonlyArray<AuditIssue> {
  const componentsByKey = new Map<string, ComponentRecord>();
  for (const component of components) {
    componentsByKey.set(componentKey(component), component);
  }

  const forwardTargets = new Set<string>();
  for (const component of components) {
    for (const [propertyName, tagName] of component.forwardsByProperty) {
      const target = resolveForwardTarget(graph, importBindingsByFile, component.filePath, tagName);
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

      const chain = followForwardingChain(
        componentsByKey,
        graph,
        importBindingsByFile,
        startKey,
        propertyName,
      );
      const hopCount = chain.length - 1;
      if (hopCount < propertyDrillingHopThreshold) continue;

      const chainKey = `${chain.join('->')}::${propertyName}`;
      if (reportedChains.has(chainKey)) continue;
      reportedChains.add(chainKey);

      const componentNames = chain.map((key) => key.split('#', 2)[1] ?? key);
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

function isTouchedByDiff(
  relevantLines: ReadonlyArray<number>,
  changedRanges: ReadonlyArray<LineRange> | undefined,
): boolean {
  if (changedRanges === undefined) return false;
  return relevantLines.some((line) =>
    changedRanges.some((range) => line >= range.start && line <= range.end),
  );
}

interface ComponentProcessingResult {
  readonly issues: ReadonlyArray<AuditIssue>;
  readonly record: ComponentRecord | undefined;
}

/**
 * Resolves one candidate's props shape, decides (in PR mode) whether the
 * diff actually touches it, and builds its wide-prop/boolean-explosion
 * issues plus (outside PR mode) its forwarding record for prop-drilling.
 * Returns `undefined` when the candidate isn't a usable component (its
 * props shape can't be determined, or — in PR mode — the diff doesn't touch it).
 */
async function processComponentCandidate(
  context: AuditContext,
  graph: ProjectGraph,
  sourceFile: SourceFile,
  relativePath: string,
  candidate: ComponentCandidate,
  changedRanges: ReadonlyArray<LineRange> | undefined,
): Promise<ComponentProcessingResult | undefined> {
  const nameNode = candidate.parameter.getNameNode();
  const resolvedProps = await resolvePropsTypeMembers(
    context,
    graph,
    sourceFile,
    relativePath,
    candidate.parameter,
  );

  let propertyNames: ReadonlyArray<string>;
  if (Node.isObjectBindingPattern(nameNode)) {
    propertyNames = extractDestructuredPropertyNames(nameNode);
  } else if (resolvedProps === undefined) {
    return undefined;
  } else {
    propertyNames = resolvedProps.members.map((member) => member.name);
  }
  if (propertyNames.length === 0) return undefined;

  if (context.isPullRequestMode) {
    const relevantLines = [
      candidate.line,
      candidate.parameter.getStartLineNumber(),
      ...(resolvedProps?.relevantLines ?? []),
    ];
    if (!isTouchedByDiff(relevantLines, changedRanges)) return undefined;
  }

  const booleanPropertyNames = resolveBooleanPropertyNames(propertyNames, resolvedProps);
  const issues = buildComponentIssues(
    candidate.name,
    relativePath,
    candidate.line,
    propertyNames,
    booleanPropertyNames,
  );

  if (context.isPullRequestMode) {
    return { issues, record: undefined };
  }

  const propsParameterName = Node.isIdentifier(nameNode) ? nameNode.getText() : undefined;
  const record: ComponentRecord = {
    filePath: relativePath,
    name: candidate.name,
    forwardsByProperty: findForwardingEdges(candidate.bodyNode, propertyNames, propsParameterName),
  };

  return { issues, record };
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
  /** Path aliases come from the tsconfig chain, which may extend a config outside the project. */
  public readonly cacheInputs: ReadonlyArray<AspectCacheInput> = ['compiler-config'];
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

    const graph = await context.getProjectGraph();
    const changedRangesByFile = context.isPullRequestMode
      ? await getChangedRangesByFile(context)
      : undefined;

    const perComponentIssues: Array<AuditIssue> = [];
    const componentRecords: Array<ComponentRecord> = [];
    const importBindingsByFile = new Map<string, ReadonlyMap<string, ImportBinding>>();
    let componentCount = 0;

    for (const file of componentFiles) {
      try {
        const content = await context.readFile(file);
        const relativePath = toRelativePosixPath(file, context.projectRoot);
        const sourceFile = parseSourceFile(relativePath, content);
        if (!sourceFile) continue;

        try {
          const changedRanges = changedRangesByFile?.get(
            path.resolve(context.projectRoot, relativePath),
          );

          for (const candidate of findComponentFunctions(sourceFile)) {
            const result = await processComponentCandidate(
              context,
              graph,
              sourceFile,
              relativePath,
              candidate,
              changedRanges,
            );
            if (result === undefined) continue;

            componentCount += 1;
            perComponentIssues.push(...result.issues);
            if (result.record !== undefined) componentRecords.push(result.record);
          }

          if (!context.isPullRequestMode) {
            importBindingsByFile.set(
              relativePath,
              await buildLocalImportBindings(context, sourceFile, graph, relativePath),
            );
          }
        } finally {
          disposeSourceFile(sourceFile);
        }
      } catch {
        // Ignore read/parse errors
      }
    }

    // Prop-drilling is a whole-project, cross-file heuristic (it follows
    // forwarding chains across the import graph), so — like other holistic
    // checks in this codebase — it only runs outside PR mode.
    const propertyDrillingIssues = context.isPullRequestMode
      ? []
      : detectPropertyDrilling(componentRecords, graph, importBindingsByFile);

    const allIssues = [...perComponentIssues, ...propertyDrillingIssues];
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
