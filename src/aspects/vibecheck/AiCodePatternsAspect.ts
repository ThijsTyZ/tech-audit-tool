import path from 'node:path';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

interface PatternCheck {
  readonly name: string;
  readonly severity: Severity;
  readonly recommendation: string;
  readonly scoreDeduction: number;
}

const builtinModules = new Set([
  'node:assert',
  'node:buffer',
  'node:child_process',
  'node:cluster',
  'node:console',
  'node:constants',
  'node:crypto',
  'node:dgram',
  'node:dns',
  'node:domain',
  'node:events',
  'node:fs',
  'node:http',
  'node:http2',
  'node:https',
  'node:inspector',
  'node:module',
  'node:net',
  'node:os',
  'node:path',
  'node:perf_hooks',
  'node:process',
  'node:punycode',
  'node:querystring',
  'node:readline',
  'node:repl',
  'node:stream',
  'node:string_decoder',
  'node:sys',
  'node:timers',
  'node:tls',
  'node:trace_events',
  'node:tty',
  'node:url',
  'node:util',
  'node:v8',
  'node:vm',
  'node:wasi',
  'node:worker_threads',
  'node:zlib',
  'assert',
  'buffer',
  'child_process',
  'cluster',
  'console',
  'constants',
  'crypto',
  'dgram',
  'dns',
  'domain',
  'events',
  'fs',
  'http',
  'http2',
  'https',
  'inspector',
  'module',
  'net',
  'os',
  'path',
  'perf_hooks',
  'process',
  'punycode',
  'querystring',
  'readline',
  'repl',
  'stream',
  'string_decoder',
  'sys',
  'timers',
  'tls',
  'trace_events',
  'tty',
  'url',
  'util',
  'v8',
  'vm',
  'wasi',
  'worker_threads',
  'zlib',
]);

function isBuiltinModule(name: string): boolean {
  return builtinModules.has(name);
}

function processPackageMatch(
  packageName: string,
  index: number,
  trimmed: string,
  filePath: string,
  installedPackages: ReadonlySet<string>,
  findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }>,
): void {
  if (!packageName) return;
  // Get the root package name (handle scoped packages)
  const rootPackage = packageName.startsWith('@')
    ? packageName.split('/').slice(0, 2).join('/')
    : (packageName.split('/')[0] ?? '');

  if (rootPackage && !installedPackages.has(rootPackage) && !isBuiltinModule(rootPackage)) {
    findings.push({
      issue: {
        severity: 'high',
        message: `Import from uninstalled package "${rootPackage}"`,
        filePath,
        line: index + 1,
        snippet: trimmed.slice(0, 120),
        recommendation:
          'This import references a package not listed in package.json. This may be a hallucinated import from AI-generated code. Install the package or remove the import.',
      },
      deduction: 8,
    });
  }
}

function isActualImportOrRequireStatement(line: string): boolean {
  return (
    /^(?:import|export)\b/.test(line) ||
    /^require\s*\(/.test(line) ||
    /^(?:const|let|var)\b[\s\S]*?=\s*require\s*\(/.test(line)
  );
}

function isImportInsideString(line: string): boolean {
  // Only skip scanning when import/require text appears inside a string-like context rather than
  // as an actual statement. Real statements must either start with import/export/require or match
  // a variable assignment to require(...).
  const stripped = line.trimStart();
  const hasImportOrRequireToken = /\bimport\s/.test(stripped) || /\brequire\s*\(/.test(stripped);

  if (!hasImportOrRequireToken) {
    return false;
  }

  return !isActualImportOrRequireStatement(stripped);
}

function checkHallucinatedImports(
  content: string,
  filePath: string,
  installedPackages: ReadonlySet<string>,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const importFromRegex = /import\s+.*\s+from\s+['"]([^./][^'"]*?)['"]/g;
  const requireRegex = /require\s*\(\s*['"]([^./][^'"]*?)['"]\s*\)/g;
  const lines = content.split('\n');

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*')) continue;

    // Skip lines where import/require appears inside a string literal (e.g. ESLint rule messages)
    if (isImportInsideString(trimmed)) continue;

    let match: RegExpExecArray | null;
    importFromRegex.lastIndex = 0;
    requireRegex.lastIndex = 0;

    const matchImport = (regex: RegExp): void => {
      while ((match = regex.exec(line)) !== null) {
        const packageName = match[1] ?? '';
        processPackageMatch(packageName, index, trimmed, filePath, installedPackages, findings);
      }
    };

    matchImport(importFromRegex);
    matchImport(requireRegex);
  }

  return findings;
}

const placeholderPatterns: ReadonlyArray<{
  readonly pattern: RegExp;
  readonly check: PatternCheck;
}> = [
  {
    pattern:
      /throw\s+new\s+Error\s*\(\s*['"](?:not\s+implemented|TODO|FIXME|implement\s+this)['"]/i,
    check: {
      name: 'Placeholder implementation (throw not implemented)',
      severity: 'high',
      recommendation:
        'Replace placeholder throw statements with actual implementations before deploying.',
      scoreDeduction: 5,
    },
  },
  {
    pattern:
      /return\s+(?:null|undefined|''|""|\[\]|\{\})\s*;\s*(?:\/\/\s*(?:placeholder|todo|fixme|temp))/i,
    check: {
      name: 'Placeholder return value',
      severity: 'medium',
      recommendation: 'Replace placeholder return values with actual logic.',
      scoreDeduction: 3,
    },
  },
  {
    pattern: /(?:\/\/|\/\*)\s*(?:AI\s+generated|generated\s+by\s+(?:chatgpt|copilot|claude|gpt))/i,
    check: {
      name: 'Unreviewed AI-generated code marker',
      severity: 'info',
      recommendation:
        'Review AI-generated code carefully for correctness, security, and maintainability.',
      scoreDeduction: 1,
    },
  },
];

const authFunctionNamePattern = /(?:isAuthenticated|isAuthorized|isAdmin|checkAuth|verifyAuth)/;
const arrowTruePattern = /[=]\s*\(\s*\)\s*=>\s*true/;
const blockReturnTruePattern = /\{\s*return\s+true\s*;?\s*\}/;

function scanFileForAiPatterns(
  content: string,
  file: string,
  projectRoot: string,
  installedPackages: ReadonlySet<string>,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const relativePath = toRelativePosixPath(file, projectRoot);

  // Check for hallucinated imports
  findings.push(...checkHallucinatedImports(content, relativePath, installedPackages));

  const lines = content.split('\n');
  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      // Still check for overly generic AI-style comments
      continue;
    }

    // Check placeholder patterns
    for (const { pattern, check } of placeholderPatterns) {
      if (pattern.test(trimmed)) {
        findings.push({
          issue: {
            severity: check.severity,
            message: check.name,
            filePath: relativePath,
            line: index + 1,
            snippet: trimmed.slice(0, 120),
            recommendation: check.recommendation,
          },
          deduction: check.scoreDeduction,
        });
      }
    }

    // Check for fake security checks
    if (
      authFunctionNamePattern.test(trimmed) &&
      (arrowTruePattern.test(trimmed) || blockReturnTruePattern.test(trimmed))
    ) {
      findings.push({
        issue: {
          severity: 'critical',
          message: 'Authentication function that always returns true',
          filePath: relativePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          recommendation:
            'This authentication/authorization check appears to always return true, which bypasses security. Implement proper authentication logic.',
        },
        deduction: 15,
      });
    }
  }

  return findings;
}

function getInstalledPackages(packageJson: Record<string, unknown>): ReadonlySet<string> {
  const packages = new Set<string>();
  const dependencies = packageJson['dependencies'] as Record<string, string> | undefined;
  const devDependencies = packageJson['devDependencies'] as Record<string, string> | undefined;
  const peerDependencies = packageJson['peerDependencies'] as Record<string, string> | undefined;

  for (const deps of [dependencies, devDependencies, peerDependencies]) {
    if (deps !== undefined) {
      for (const name of Object.keys(deps)) {
        packages.add(name);
      }
    }
  }

  return packages;
}

function checkTestToSourceRatio(
  allFiles: ReadonlyArray<string>,
): { readonly issue: AuditIssue; readonly deduction: number } | undefined {
  const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx']);
  const sourceFiles = allFiles.filter(
    (file) =>
      sourceExtensions.has(path.extname(file)) &&
      !file.includes('.test.') &&
      !file.includes('.spec.') &&
      !file.includes('__tests__'),
  );
  const testFiles = allFiles.filter((file) => file.includes('.test.') || file.includes('.spec.'));

  if (sourceFiles.length > 20 && testFiles.length < sourceFiles.length * 0.1) {
    const maxListedFiles = 10;
    const testedBaseNames = new Set(
      testFiles.map((file) => path.basename(file).replace(/\.(test|spec)\./, '.')),
    );
    const untestedExamples = sourceFiles
      .filter((file) => !testedBaseNames.has(path.basename(file)))
      .slice(0, maxListedFiles);
    const exampleList = untestedExamples.map((file) => `- \`${file}\``).join('\n');
    const moreCount = sourceFiles.length - untestedExamples.length;

    return {
      issue: {
        severity: 'high',
        message: `Very low test-to-source ratio: ${testFiles.length.toString()} test files for ${sourceFiles.length.toString()} source files (${((testFiles.length / sourceFiles.length) * 100).toFixed(0)}%)`,
        details: `Source files without a matching test file (showing ${untestedExamples.length.toString()} of ${sourceFiles.length.toString()}):\n${exampleList}${moreCount > 0 ? `\n…and ${moreCount.toString()} more` : ''}`,
        recommendation:
          'AI-generated projects often lack adequate test coverage. Add tests for critical business logic and edge cases, starting with the files listed above.',
      },
      deduction: 10,
    };
  }

  return undefined;
}

export class AiCodePatternsAspect implements AuditAspect {
  public readonly id = 'ai-code-patterns' as AspectId;
  public readonly name = 'AI Code Patterns (Vibe Check)';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    // Load installed packages
    let installedPackages: ReadonlySet<string> = new Set();
    try {
      const packageJsonContent = await context.readFile('package.json');
      const packageJson = JSON.parse(packageJsonContent) as Record<string, unknown>;
      installedPackages = getInstalledPackages(packageJson);
    } catch {
      // No package.json
    }

    // Scan source files
    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);
        const findings = scanFileForAiPatterns(
          content,
          file,
          context.projectRoot,
          installedPackages,
        );
        for (const { issue, deduction } of findings) {
          score -= deduction;
          issues.push(issue);
        }
      } catch {
        // Ignore read errors
      }
    }

    // Check test-to-source ratio
    const ratioFinding = checkTestToSourceRatio(context.files);
    if (ratioFinding !== undefined) {
      score -= ratioFinding.deduction;
      issues.push(ratioFinding.issue);
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} AI code pattern issue(s).`
          : 'No AI code pattern issues detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for AI-typical code patterns (hallucinated imports, placeholder implementations, fake auth checks, test coverage gaps).`,
      issues,
    };
  }
}
