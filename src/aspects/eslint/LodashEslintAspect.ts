import fs from 'node:fs';
import path from 'node:path';
import { Node, SyntaxKind, type CallExpression, type SourceFile } from 'ts-morph';

import { lodashEslintRules } from './LodashEslintRules';
import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
  type RuleId,
} from '../../types';
import { disposeSourceFile, parseSourceFile } from '../../utils/astParser';
import { ensureDockerImage, runDockerContainer } from '../../utils/docker';
import { defaultIgnoreGlobs, fileFilters } from '../../utils/fileFilters';
import { applyPullRequestFilter, isAspectResult } from '../../utils/pullRequestFilter';

interface EslintMessage {
  ruleId: RuleId | null;
  severity: number;
  message: string;
  line: number;
  column: number;
}

interface EslintResult {
  filePath: string;
  messages: Array<EslintMessage>;
  errorCount: number;
  warningCount: number;
}

/** Matches an import/require module specifier against lodash, lodash-es, a lodash subpath, or underscore. */
function isLodashModuleSpecifier(specifier: string): boolean {
  return (
    specifier === 'lodash' ||
    specifier === 'lodash-es' ||
    specifier === 'underscore' ||
    specifier.startsWith('lodash/')
  );
}

function isRequireCall(call: CallExpression): boolean {
  const expression = call.getExpression();
  return Node.isIdentifier(expression) && expression.getText() === 'require';
}

function isDynamicImportCall(call: CallExpression): boolean {
  return call.getExpression().getKind() === SyntaxKind.ImportKeyword;
}

function getStringLiteralArgument(call: CallExpression): string | undefined {
  const [firstArgument] = call.getArguments();
  return firstArgument && Node.isStringLiteral(firstArgument)
    ? firstArgument.getLiteralValue()
    : undefined;
}

/** Walks a parsed source file's AST for a static import, re-export, `require()`, or dynamic `import()` of lodash/underscore. */
function sourceFileImportsLodash(sourceFile: SourceFile): boolean {
  for (const importDeclaration of sourceFile.getImportDeclarations()) {
    if (isLodashModuleSpecifier(importDeclaration.getModuleSpecifierValue())) return true;
  }

  for (const exportDeclaration of sourceFile.getExportDeclarations()) {
    const specifier = exportDeclaration.getModuleSpecifierValue();
    if (specifier !== undefined && isLodashModuleSpecifier(specifier)) return true;
  }

  for (const call of sourceFile.getDescendantsOfKind(SyntaxKind.CallExpression)) {
    if (!isRequireCall(call) && !isDynamicImportCall(call)) continue;
    const moduleSpecifier = getStringLiteralArgument(call);
    if (moduleSpecifier !== undefined && isLodashModuleSpecifier(moduleSpecifier)) return true;
  }

  return false;
}

/**
 * ts-morph can't parse a `.vue` single-file-component directly (it isn't
 * valid TS/JS syntax on its own), so this pulls just the `<script>` block(s)
 * out via regex and hands that extracted, plain TS/JS text to the AST parser
 * — the regex only isolates the script region, it never itself decides
 * whether lodash is imported.
 */
function extractVueScriptContent(content: string): {
  readonly script: string;
  readonly virtualFileName: string;
} {
  const scriptBlockPattern = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
  const scriptSegments: Array<string> = [];
  let isTypeScript = false;

  for (const match of content.matchAll(scriptBlockPattern)) {
    const [, attributes, body] = match;
    if (attributes && /lang\s*=\s*["']tsx?["']/.test(attributes)) {
      isTypeScript = true;
    }
    scriptSegments.push(body ?? '');
  }

  return {
    script: scriptSegments.join('\n'),
    virtualFileName: isTypeScript ? 'component.ts' : 'component.js',
  };
}

function fileImportsLodash(filePath: string, content: string): boolean {
  const { script, virtualFileName } = filePath.endsWith('.vue')
    ? extractVueScriptContent(content)
    : { script: content, virtualFileName: filePath };

  if (!script.trim()) return false;

  const sourceFile = parseSourceFile(virtualFileName, script);
  if (!sourceFile) return false;

  try {
    return sourceFileImportsLodash(sourceFile);
  } finally {
    disposeSourceFile(sourceFile);
  }
}

export class LodashEslintAspect implements AuditAspect {
  public readonly id = 'lodash-eslint' as AspectId;
  public readonly name = 'Lodash ESLint Analysis';

  private readonly dockerImageName = 'eslint-audit:v1.4.17';

  public async run(context: AuditContext): Promise<AspectResult> {
    try {
      const isLodashProject = await this.detectLodash(context);
      if (!isLodashProject) {
        return {
          aspectId: this.id,
          aspectName: this.name,
          score: 100,
          summary: 'Lodash not found in this project. Skipping analysis.',
          details:
            'No lodash, lodash-es, or underscore dependency was found in package.json and no import patterns were detected in source files.',
          issues: [],
        };
      }

      // Ensure Docker image is built
      const dockerfilePath = path.join(__dirname, '../../../docker/Dockerfile');
      ensureDockerImage(dockerfilePath, this.dockerImageName);

      const mountRoot = context.monorepoRoot || context.projectRoot;
      const subProjectPath = path.relative(mountRoot, context.projectRoot);

      const ignorePatterns = await this.getIgnorePatterns(context);

      // Run ESLint in Docker container with environment variables
      const environmentVariables = {
        ESLINT_RULES: JSON.stringify(lodashEslintRules),
        ESLINT_IGNORE_PATTERNS: JSON.stringify(ignorePatterns),
        ESLINT_SUBPROJECT_PATH: subProjectPath || '.',
      };

      console.log(`[LodashESLint] Starting analysis for ${context.projectRoot}...`);

      const output = runDockerContainer(this.dockerImageName, mountRoot, environmentVariables);

      const results = JSON.parse(output) as Array<EslintResult>;
      let { issues, errorCount, warningCount } = this.processResults(context, results);

      // In PR mode, filter issues to only changed files
      if (context.isPullRequestMode) {
        const pullRequestResult = await applyPullRequestFilter(
          context,
          issues,
          this.id,
          this.name,
          'Lodash ESLint',
        );
        if (isAspectResult(pullRequestResult)) return pullRequestResult;
        ({ errorCount, warningCount } = pullRequestResult);
        issues = [...pullRequestResult.issues];
      }

      const totalIssues = errorCount + warningCount;
      const score = Math.max(0, 100 - totalIssues * 2);

      return {
        aspectId: this.id,
        aspectName: this.name,
        score,
        summary:
          totalIssues === 0
            ? 'No Lodash ESLint issues found.'
            : `Found ${totalIssues.toString()} Lodash ESLint issue(s).`,
        details: `Ran Lodash-specific ESLint analysis using Docker.\nErrors: ${errorCount.toString()}, Warnings: ${warningCount.toString()}`,
        issues,
      };
    } catch (error) {
      return {
        aspectId: this.id,
        aspectName: this.name,
        score: 0,
        summary: 'Lodash ESLint Analysis failed.',
        details: `Error: ${error instanceof Error ? error.message : String(error)}`,
        issues: [],
      };
    }
  }

  private async getIgnorePatterns(context: AuditContext): Promise<Array<string>> {
    const { projectRoot } = context;
    let gitignorePatterns: Array<string> = [];
    try {
      const gitignorePath = path.join(projectRoot, '.gitignore');
      if (fs.existsSync(gitignorePath)) {
        const gitignoreContent = await fs.promises.readFile(gitignorePath, 'utf8');
        gitignorePatterns = gitignoreContent
          .split('\n')
          .map((line: string) => line.trim())
          .filter((line: string) => line && !line.startsWith('#') && !line.startsWith('!'));
      }
    } catch {
      // .gitignore doesn't exist, that's okay
    }

    return [...new Set([...defaultIgnoreGlobs, ...gitignorePatterns])];
  }

  private processResults(
    context: AuditContext,
    results: Array<EslintResult>,
  ): { issues: Array<AuditIssue>; errorCount: number; warningCount: number } {
    const issues: Array<AuditIssue> = [];
    let errorCount = 0;
    let warningCount = 0;

    for (const result of results) {
      for (const message of result.messages) {
        // Only include lodash-related issues
        if (
          message.ruleId &&
          (message.ruleId.startsWith('lodash/') ||
            message.ruleId.startsWith('you-dont-need-lodash-underscore/'))
        ) {
          if (message.severity === 2) {
            errorCount++;
          } else {
            warningCount++;
          }
          issues.push(this.mapMessageToIssue(context, result.filePath, message));
        }
      }
    }

    return { issues, errorCount, warningCount };
  }

  private mapMessageToIssue(
    context: AuditContext,
    filePath: string,
    message: EslintMessage,
  ): AuditIssue {
    let hostFilePath = filePath;
    const mountRoot = context.monorepoRoot || context.projectRoot;

    if (hostFilePath.startsWith('/project/')) {
      hostFilePath = path.join(mountRoot, hostFilePath.replace('/project/', ''));
    } else if (hostFilePath.startsWith('/project')) {
      hostFilePath = path.join(mountRoot, hostFilePath.replace('/project', ''));
    }

    const relativePath = path.relative(context.projectRoot, hostFilePath);

    const line = message.line || 0;
    const column = message.column || 0;
    const locationInfo = line > 0 ? `${line}:${column}` : 'unknown location';

    return {
      severity: message.severity === 2 ? 'medium' : 'low',
      message: `[Lodash] ${message.message}`,
      filePath: relativePath,
      line: message.line,
      details: `Rule: ${message.ruleId}\nFile: ${relativePath}:${locationInfo}`,
      recommendation: 'Optimize or fix the reported Lodash usage.',
    };
  }

  private async detectLodash(context: AuditContext): Promise<boolean> {
    const checkPackageJson = async (fileName: string, rootDirectory: string): Promise<boolean> => {
      try {
        const filePath = path.join(rootDirectory, fileName);
        if (
          await fs.promises
            .access(filePath)
            .then(() => true)
            .catch(() => false)
        ) {
          // eslint-disable-next-line unicorn/prefer-json-parse-buffer
          const content = await fs.promises.readFile(filePath, 'utf8');
          const packageData = JSON.parse(content) as {
            dependencies?: Record<string, string>;
            devDependencies?: Record<string, string>;
          };
          const deps = { ...packageData.dependencies, ...packageData.devDependencies };

          if (deps['lodash'] || deps['lodash-es'] || deps['underscore']) {
            console.log(`[LodashESLint] Found Lodash/Underscore dependency in ${fileName}.`);
            return true;
          }
        }
      } catch (error) {
        console.debug(`[LodashESLint] Error reading ${fileName}: ${String(error)}`);
      }
      return false;
    };

    // 1. Check project package.json
    console.log(`[LodashESLint] Checking dependencies in package.json...`);
    if (await checkPackageJson('package.json', context.projectRoot)) {
      return true;
    }

    // 2. Check monorepo root package.json if different
    if (context.monorepoRoot && context.monorepoRoot !== context.projectRoot) {
      console.log(`[LodashESLint] Checking dependencies in monorepo root package.json...`);
      if (await checkPackageJson('package.json', context.monorepoRoot)) {
        return true;
      }
    }

    console.log(
      `[LodashESLint] Lodash not explicitly listed in package.json. Falling back to source scan...`,
    );

    // 3. Fallback: parse each candidate file's AST and look for an actual
    // import/require/dynamic-import of lodash/lodash-es/underscore. Unlike a
    // text regex, this can't be fooled by a quoted module name that merely
    // appears inside a comment or a string literal (e.g. an error message or
    // a project-profile detector calling hasDependency(pkg, 'lodash')).
    const sourceFiles = context.files.filter((file) => {
      if (!fileFilters.isSourceFile(file)) return false;
      // Prevent self-detection when auditing this tool itself
      if (file.endsWith('LodashEslintAspect.ts') || file.endsWith('LodashEslintRules.ts'))
        return false;

      return (
        file.endsWith('.ts') ||
        file.endsWith('.tsx') ||
        file.endsWith('.js') ||
        file.endsWith('.jsx') ||
        file.endsWith('.vue')
      );
    });

    console.log(
      `[LodashESLint] Checking ${sourceFiles.length.toString()} source files for import patterns...`,
    );

    // Check a sample of files for performance
    const sampleSize = Math.min(sourceFiles.length, 200);
    for (let index = 0; index < sampleSize; index++) {
      const file = sourceFiles[index];
      if (!file) continue;

      try {
        const content = await context.readFile(file);
        if (fileImportsLodash(file, content)) {
          console.log(`[LodashESLint] Found Lodash import in ${file}.`);
          return true;
        }
      } catch {
        // Skip files that can't be read
      }
    }

    console.log(`[LodashESLint] Lodash not detected in ${context.projectRoot}.`);
    return false;
  }
}
