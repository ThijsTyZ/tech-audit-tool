import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

/**
 * Local-checkout fallbacks shared by the GitLab, Bitbucket and Azure DevOps reporters,
 * used when the platform API cannot provide the PR's diff or head commit.
 */

const execFileAsync = promisify(execFile);

/** stdout cap for local `git diff` — Node's ~1MB default overflows on large PR diffs. */
const gitDiffMaxBuffer = 100 * 1024 * 1024;

export function parseDiffValidLinesFromGitDiff(
  diffOutput: string,
): ReadonlyMap<string, ReadonlySet<number>> {
  const result = new Map<string, Set<number>>();
  let currentFile: string | undefined;
  let currentValidLines = new Set<number>();
  let currentLine = 0;

  for (const line of diffOutput.split('\n')) {
    if (line.startsWith('+++ b/')) {
      if (currentFile !== undefined) {
        result.set(currentFile, currentValidLines);
      }
      currentFile = line.slice(6).trim();
      currentValidLines = new Set<number>();
      continue;
    }
    const hunkHeader = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (hunkHeader) {
      currentLine = Number(hunkHeader[1]) - 1;
      continue;
    }
    if ((line.startsWith('+') && !line.startsWith('+++')) || line.startsWith(' ')) {
      currentLine++;
      currentValidLines.add(currentLine);
    }
  }

  if (currentFile !== undefined) {
    result.set(currentFile, currentValidLines);
  }

  return result;
}

/**
 * Diff lines from a local `git diff` against the PR's base branch, trying progressively
 * looser refs. Returns undefined when no checkout is present or every attempt fails.
 */
export async function fetchLocalDiffLines(
  projectRoot: string | undefined,
  baseBranch: string | undefined,
  headSha: string | undefined,
): Promise<ReadonlyMap<string, ReadonlySet<number>> | undefined> {
  if (!projectRoot) return undefined;

  const targetRef = baseBranch ? `origin/${baseBranch}` : 'origin/main';
  const sourceRef = headSha && headSha.length > 0 && headSha !== 'HEAD' ? headSha : 'HEAD';
  const diffArgumentSets: ReadonlyArray<ReadonlyArray<string>> = [
    ['diff', '-U0', `${targetRef}...${sourceRef}`],
    ...(baseBranch ? [['diff', '-U0', `${baseBranch}...${sourceRef}`]] : []),
    ['diff', '-U0', 'HEAD~1...HEAD'],
  ];

  for (const commandArguments of diffArgumentSets) {
    try {
      // execFile (no shell) — targetRef/baseBranch/sourceRef come from the PR API
      // and must never be interpolated into a shell command string.
      const { stdout } = await execFileAsync('git', commandArguments, {
        cwd: projectRoot,
        maxBuffer: gitDiffMaxBuffer,
      });
      if (stdout.trim().length > 0) {
        return parseDiffValidLinesFromGitDiff(stdout);
      }
    } catch {
      // Try next diff command
    }
  }

  return undefined;
}

/** The local checkout's HEAD commit, or the literal 'HEAD' when it cannot be resolved. */
export async function resolveLocalHeadSha(projectRoot: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: projectRoot });
    return stdout.trim();
  } catch {
    return 'HEAD';
  }
}
