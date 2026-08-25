import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { Project, ScriptKind, type Node, type SourceFile } from 'ts-morph';

/**
 * Shared, throwaway ts-morph `Project` used to parse individual file contents
 * in isolation (no real tsconfig/type-checking). `useInMemoryFileSystem`
 * keeps parsing self-contained — aspects call this with content already
 * fetched via `AuditContext.readFile`, never touching disk directly.
 */
const project = new Project({
  useInMemoryFileSystem: true,
  skipFileDependencyResolution: true,
});

function scriptKindFor(filePath: string): ScriptKind {
  if (filePath.endsWith('.tsx')) return ScriptKind.TSX;
  if (filePath.endsWith('.jsx')) return ScriptKind.JSX;
  if (filePath.endsWith('.js') || filePath.endsWith('.mjs') || filePath.endsWith('.cjs')) {
    return ScriptKind.JS;
  }
  return ScriptKind.TS;
}

/**
 * Parses source text into a ts-morph `SourceFile` for AST-based analysis, or
 * returns `undefined` if the content fails to parse (e.g. a syntax error in
 * work-in-progress code). Each call creates and discards its own in-memory
 * file so parse state never leaks between unrelated files.
 *
 * `filePath` only needs to be unique within this project's lifetime and to
 * carry the right extension for ts-morph to pick the correct parser (TS vs
 * TSX vs JS); it does not need to exist on disk.
 */
export function parseSourceFile(filePath: string, content: string): SourceFile | undefined {
  const scriptKind = scriptKindFor(filePath);
  // A fresh, unique in-memory path per call avoids collisions when the same
  // filePath is parsed more than once (e.g. across aspects, or re-runs). The
  // uuid is inserted before the extension (rather than appended after it) so
  // the path still ends in a real extension — the TS checker classifies a
  // file's script kind from its extension for some operations (e.g. resolving
  // a parameter's full type via `Node.getType()`) independently of the
  // explicit `scriptKind` passed to `createSourceFile`, and a non-standard
  // trailing extension like `.tmp` silently degrades those to `any`.
  const { dir, name, ext } = path.posix.parse(filePath);
  const uniquePath = path.posix.join(dir, `${name}.${randomUUID()}${ext}`);

  try {
    const sourceFile = project.createSourceFile(uniquePath, content, {
      scriptKind,
      overwrite: true,
    });
    return sourceFile;
  } catch {
    return undefined;
  }
}

/**
 * Removes a `SourceFile` from the shared project once an aspect is done with
 * it, so long-running processes (e.g. auditing many files in one run) don't
 * accumulate unbounded in-memory ASTs.
 */
export function disposeSourceFile(sourceFile: SourceFile): void {
  project.removeSourceFile(sourceFile);
}

/**
 * Returns the 1-based line number a node starts on, matching the convention
 * used throughout the codebase for `AuditIssue.line`.
 */
export function getNodeLine(node: Node): number {
  return node.getStartLineNumber();
}

/**
 * Returns the trimmed text of the line a node starts on, for use as an
 * `AuditIssue.snippet`. Falls back to the node's own trimmed text if the line
 * can't be resolved.
 */
export function getNodeLineText(node: Node): string {
  const sourceFile = node.getSourceFile();
  const lineNumber = getNodeLine(node);
  const lineText = sourceFile.getFullText().split('\n')[lineNumber - 1];
  return (lineText ?? node.getText()).trim();
}
