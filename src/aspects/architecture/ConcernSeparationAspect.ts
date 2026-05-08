import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
} from '../../types';
import {
  createGitignoreFilter,
  filterSourceFiles,
  toRelativePosixPath,
} from '../../utils/fileFilters';

const apiCallPattern =
  /(?:fetch\s*\(|axios\.|\.get\s*\(|\.post\s*\(|\.put\s*\(|\.patch\s*\(|\.delete\s*\(|useSWR|useQuery|useMutation)/;
const componentExtensions = new Set(['.tsx', '.jsx', '.vue', '.svelte']);
const hooksPattern = /(?:\/hooks\/|\.hook\.|use[A-Z])/;
const servicesPattern = /(?:\/services\/|\/api\/|\.service\.|\.api\.)/;
const globalMutablePattern = /^export\s+(?:let|var)\s+/;
const windowAssignmentPattern = /(?:window|globalThis)\.[a-zA-Z_$]+\s*=/;

function isComponentFile(filePath: string): boolean {
  const extension = filePath.slice(filePath.lastIndexOf('.'));
  return componentExtensions.has(extension);
}

function isHooksOrServicesFile(filePath: string): boolean {
  return hooksPattern.test(filePath) || servicesPattern.test(filePath);
}

function scanFileForConcernIssues(
  content: string,
  file: string,
  projectRoot: string,
): ReadonlyArray<{ readonly issue: AuditIssue; readonly deduction: number }> {
  const findings: Array<{ readonly issue: AuditIssue; readonly deduction: number }> = [];
  const relativePath = toRelativePosixPath(file, projectRoot);
  const lines = content.split('\n');
  const isComponent = isComponentFile(file);
  const isHookOrService = isHooksOrServicesFile(file);

  for (const [index, line] of lines.entries()) {
    const trimmed = line.trim();
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) {
      continue;
    }

    // API calls directly in component files (not in hooks/services)
    if (
      isComponent &&
      !isHookOrService &&
      apiCallPattern.test(trimmed) && // Exclude imports and type definitions
      !trimmed.startsWith('import') &&
      !trimmed.startsWith('type') &&
      !trimmed.startsWith('interface')
    ) {
      findings.push({
        issue: {
          severity: 'medium',
          message: 'API call directly in component file',
          filePath: relativePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          recommendation:
            'Move API calls to custom hooks or service modules. Components should focus on presentation logic.',
        },
        deduction: 3,
      });
    }

    // Global mutable state
    if (globalMutablePattern.test(trimmed)) {
      findings.push({
        issue: {
          severity: 'high',
          message: 'Exported mutable variable (export let/var)',
          filePath: relativePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          recommendation:
            'Avoid exporting mutable variables. Use a state management solution or export functions/getters instead.',
        },
        deduction: 5,
      });
    }

    // Window/global assignments
    if (windowAssignmentPattern.test(trimmed)) {
      findings.push({
        issue: {
          severity: 'medium',
          message: 'Global state via window/globalThis assignment',
          filePath: relativePath,
          line: index + 1,
          snippet: trimmed.slice(0, 120),
          recommendation:
            'Avoid assigning to window/globalThis. Use proper state management or dependency injection.',
        },
        deduction: 3,
      });
    }
  }

  return findings;
}

function detectMixedStateManagement(
  content: string,
  file: string,
  projectRoot: string,
  statePatterns: Map<string, number>,
): void {
  const relativePath = toRelativePosixPath(file, projectRoot);
  const patterns: ReadonlyArray<{ readonly name: string; readonly regex: RegExp }> = [
    { name: 'Redux', regex: /(?:useSelector|useDispatch|createSlice|configureStore|connect\()/ },
    { name: 'Context', regex: /(?:createContext|useContext)\s*[(<]/ },
    { name: 'Zustand', regex: /(?:create\s*\(\s*\(set|useStore)/ },
    { name: 'MobX', regex: /(?:makeObservable|makeAutoObservable|observer\()/ },
    { name: 'Jotai', regex: /(?:atom\(|useAtom)/ },
    { name: 'Recoil', regex: /(?:atom\(|useRecoilState|useRecoilValue)/ },
  ];

  for (const { name, regex } of patterns) {
    if (regex.test(content)) {
      statePatterns.set(name, (statePatterns.get(name) ?? 0) + 1);
    }
  }
}

export class ConcernSeparationAspect implements AuditAspect {
  public readonly id = 'concern-separation' as AspectId;
  public readonly name = 'Concern Separation';

  public async run(context: AuditContext): Promise<AspectResult> {
    const issues: Array<AuditIssue> = [];
    let score = 100;

    const ig = await createGitignoreFilter(context);
    const sourceExtensions = ['.ts', '.tsx', '.js', '.jsx', '.vue', '.svelte'];
    const sourceFiles = await filterSourceFiles(context, ig, sourceExtensions);

    const statePatterns = new Map<string, number>();

    for (const file of sourceFiles) {
      try {
        const content = context.isPullRequestMode
          ? await context.getDiff(file)
          : await context.readFile(file);

        const findings = scanFileForConcernIssues(content, file, context.projectRoot);
        for (const { issue, deduction } of findings) {
          score -= deduction;
          issues.push(issue);
        }

        detectMixedStateManagement(content, file, context.projectRoot, statePatterns);
      } catch {
        // Ignore read errors
      }
    }

    // Check for mixed state management
    if (statePatterns.size > 2) {
      const patternNames = [...statePatterns.keys()].join(', ');
      issues.push({
        severity: 'medium',
        message: `Mixed state management patterns detected: ${patternNames}`,
        recommendation:
          'Using multiple state management libraries creates inconsistency. Standardize on one approach for better maintainability.',
      });
      score -= 5;
    }

    score = Math.max(0, score);

    return {
      aspectId: this.id,
      aspectName: this.name,
      score,
      summary:
        issues.length > 0
          ? `Found ${issues.length.toString()} concern separation issue(s).`
          : 'No concern separation issues detected.',
      details: `Scanned ${sourceFiles.length.toString()} files for concern separation (API calls in components, global mutable state, mixed state management).`,
      issues,
    };
  }
}
