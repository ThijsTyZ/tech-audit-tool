import fs from 'node:fs';
import path from 'node:path';

import { lodashEslintRules } from './LodashEslintRules';
import {
  type AuditAspect,
  type AuditContext,
  type AspectResult,
  type AuditIssue,
  type AspectId,
  type RuleId,
} from '../../types';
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

    // 3. Fallback: check for common Lodash/Underscore import patterns
    // Each pattern requires the quoted module specifier to be immediately
    // preceded by an actual import/require keyword, not just any quoted
    // "lodash"/"underscore" string — a bare match would also fire on code
    // that merely checks for the dependency by name (e.g. a project-profile
    // detector calling hasDependency(pkg, 'lodash', 'lodash-es')) without
    // ever importing it.
    const lodashModuleSpecifier = String.raw`(?:lodash(?:-es)?|lodash/[^'"]+|underscore)`;
    const lodashImportPatterns = [
      new RegExp(String.raw`\bfrom\s+['"]${lodashModuleSpecifier}['"]`),
      new RegExp(String.raw`\bimport\s+['"]${lodashModuleSpecifier}['"]`),
      new RegExp(String.raw`\brequire\(\s*['"]${lodashModuleSpecifier}['"]\s*\)`),
      new RegExp(String.raw`\bimport\(\s*['"]${lodashModuleSpecifier}['"]\s*\)`),
    ];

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
        if (lodashImportPatterns.some((pattern) => pattern.test(content))) {
          console.log(`[LodashESLint] Found Lodash import pattern in ${file}.`);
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
