import path from 'node:path';
import { runLiveDiagnostics, type LiveDiagnostic, type Severity } from 'tech-audit-tool';
import * as vscode from 'vscode';

const diagnosticSource = 'tech-audit';
const configurationSection = 'techAudit';

/**
 * Maps audit severities onto the four levels VS Code understands. `critical`
 * and `high` are the ones that should block a commit, so they surface as
 * errors; everything else stays advisory.
 */
export function toDiagnosticSeverity(severity: Severity): vscode.DiagnosticSeverity {
  if (severity === 'critical' || severity === 'high') return vscode.DiagnosticSeverity.Error;
  if (severity === 'medium') return vscode.DiagnosticSeverity.Warning;
  if (severity === 'low') return vscode.DiagnosticSeverity.Information;
  return vscode.DiagnosticSeverity.Hint;
}

function getConfiguration(): vscode.WorkspaceConfiguration {
  return vscode.workspace.getConfiguration(configurationSection);
}

function isEnabled(): boolean {
  return getConfiguration().get<boolean>('enable', true);
}

function isRunOnSaveEnabled(): boolean {
  return getConfiguration().get<boolean>('runOnSave', true);
}

function isRunOnOpenEnabled(): boolean {
  return getConfiguration().get<boolean>('runOnOpen', false);
}

function buildRange(document: vscode.TextDocument, line: number): vscode.Range {
  const lineIndex = Math.min(Math.max(line - 1, 0), Math.max(document.lineCount - 1, 0));
  return document.lineAt(lineIndex).range;
}

function buildDiagnostic(
  document: vscode.TextDocument,
  finding: LiveDiagnostic,
): vscode.Diagnostic {
  const message =
    finding.recommendation === undefined
      ? finding.message
      : `${finding.message}\n\n${finding.recommendation}`;

  const diagnostic = new vscode.Diagnostic(
    buildRange(document, finding.line),
    message,
    toDiagnosticSeverity(finding.severity),
  );
  diagnostic.source = `${diagnosticSource} (${finding.aspectName})`;
  diagnostic.code = finding.aspectId;
  return diagnostic;
}

class LiveDiagnosticsController {
  private readonly collection: vscode.DiagnosticCollection;
  private readonly output: vscode.OutputChannel;
  private readonly statusBarItem: vscode.StatusBarItem;
  private readonly runningDocuments = new Set<string>();
  /** Documents saved while their own run was in flight, owed one follow-up run. */
  private readonly pendingDocuments = new Map<string, vscode.TextDocument>();

  public constructor() {
    this.collection = vscode.languages.createDiagnosticCollection(diagnosticSource);
    this.output = vscode.window.createOutputChannel('Tech Audit');
    this.statusBarItem = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
    this.statusBarItem.text = '$(sync~spin) Tech Audit';
  }

  public get disposables(): Array<vscode.Disposable> {
    return [this.collection, this.output, this.statusBarItem];
  }

  public clear(): void {
    this.collection.clear();
  }

  public async analyzeDocument(document: vscode.TextDocument): Promise<void> {
    // Diagnostics published earlier would otherwise keep showing after the
    // master switch is turned off, as if they were still being maintained.
    if (!isEnabled()) {
      this.collection.delete(document.uri);
      return;
    }
    if (document.uri.scheme !== 'file') return;

    const workspaceFolder = vscode.workspace.getWorkspaceFolder(document.uri);
    if (workspaceFolder === undefined) return;

    const documentKey = document.uri.toString();
    // Two concurrent runs over the same file would race each other to the
    // diagnostic collection, so a save during a run is queued instead: the
    // in-flight run publishes results for content that is already stale.
    if (this.runningDocuments.has(documentKey)) {
      this.pendingDocuments.set(documentKey, document);
      return;
    }
    this.runningDocuments.add(documentKey);

    const projectRoot = workspaceFolder.uri.fsPath;
    const relativePath = path.relative(projectRoot, document.uri.fsPath);
    this.statusBarItem.show();

    try {
      const configuration = getConfiguration();
      const result = await runLiveDiagnostics({
        projectRoot,
        filePaths: [relativePath],
        minimumSeverity: configuration.get<Severity>('minimumSeverity', 'low'),
        aspectIds: configuration.get<Array<string>>('aspects', []),
        aspectTimeoutMs: configuration.get<number>('aspectTimeoutMs', 15_000),
      });

      this.collection.set(
        document.uri,
        result.diagnostics.map((finding) => buildDiagnostic(document, finding)),
      );
      this.output.appendLine(
        `${relativePath}: ${result.diagnostics.length.toString()} finding(s) from ${result.aspectIds.length.toString()} aspect(s)`,
      );
      // An aspect that timed out or threw produces no diagnostic, so without
      // this the file would look clean because the analysis failed.
      for (const failure of result.executionFailures) {
        this.output.appendLine(
          `${relativePath}: ${failure.aspectName} did not run — ${failure.message}`,
        );
      }
    } catch (error) {
      // Leaving the previous diagnostics in place would present findings from
      // an older version of the file as if they were current.
      this.collection.delete(document.uri);
      const reason = error instanceof Error ? error.message : String(error);
      this.output.appendLine(`${relativePath}: analysis failed — ${reason}`);
    } finally {
      this.runningDocuments.delete(documentKey);
      // The status bar is shared by every in-flight run, so it may only be
      // hidden once the last of them is done.
      if (this.runningDocuments.size === 0) {
        this.statusBarItem.hide();
      }
      const pendingDocument = this.pendingDocuments.get(documentKey);
      if (pendingDocument !== undefined) {
        this.pendingDocuments.delete(documentKey);
        this.scheduleAnalysis(pendingDocument);
      }
    }
  }

  public dropDiagnosticsFor(document: vscode.TextDocument): void {
    this.collection.delete(document.uri);
    this.pendingDocuments.delete(document.uri.toString());
  }

  /**
   * Fire-and-forget entry point for event handlers, which cannot await.
   * `analyzeDocument` already reports its own failures, so the catch is only
   * here to keep a rejection from escaping as an unhandled promise.
   */
  public scheduleAnalysis(document: vscode.TextDocument): void {
    this.analyzeDocument(document).catch((error: unknown) => {
      this.output.appendLine(`Analysis failed unexpectedly: ${String(error)}`);
    });
  }
}

export function activate(context: vscode.ExtensionContext): void {
  const controller = new LiveDiagnosticsController();

  context.subscriptions.push(
    ...controller.disposables,
    vscode.workspace.onDidSaveTextDocument((document) => {
      if (!isRunOnSaveEnabled()) return;
      controller.scheduleAnalysis(document);
    }),
    vscode.workspace.onDidOpenTextDocument((document) => {
      if (!isRunOnOpenEnabled()) return;
      controller.scheduleAnalysis(document);
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      controller.dropDiagnosticsFor(document);
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (!event.affectsConfiguration(`${configurationSection}.enable`)) return;
      // Already-open files keep their squiggles otherwise, since nothing
      // re-analyzes them once the extension has been switched off.
      if (!isEnabled()) controller.clear();
    }),
    vscode.commands.registerCommand('techAudit.analyzeActiveFile', async () => {
      const editor = vscode.window.activeTextEditor;
      if (editor === undefined) {
        await vscode.window.showInformationMessage('Tech Audit: no active file to analyze.');
        return;
      }
      await controller.analyzeDocument(editor.document);
    }),
    vscode.commands.registerCommand('techAudit.analyzeOpenFiles', async () => {
      for (const document of vscode.workspace.textDocuments) {
        await controller.analyzeDocument(document);
      }
    }),
    vscode.commands.registerCommand('techAudit.clearDiagnostics', () => {
      controller.clear();
    }),
  );

  if (isEnabled() && isRunOnOpenEnabled()) {
    const activeEditor = vscode.window.activeTextEditor;
    if (activeEditor !== undefined) {
      controller.scheduleAnalysis(activeEditor.document);
    }
  }
}

export function deactivate(): void {
  // Everything the extension owns is registered in `context.subscriptions`.
}
