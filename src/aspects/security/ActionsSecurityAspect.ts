import { parse as parseYaml } from 'yaml';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';

/** A workflow under `.github/workflows/`, or a composite action's `action.yml`. */
interface ActionsFile {
  readonly filePath: string;
  readonly kind: 'workflow' | 'action';
  readonly content: string;
  readonly document: Readonly<Record<string, unknown>>;
}

interface Step {
  readonly uses?: string;
  readonly run?: string;
  readonly with: Readonly<Record<string, unknown>>;
  readonly env: Readonly<Record<string, unknown>>;
}

const severityPenalty: Readonly<Record<Severity, number>> = {
  critical: 25,
  high: 15,
  medium: 5,
  low: 2,
  info: 0,
};

const fullCommitSha = /^[\da-f]{40}$/iu;

/** Owners whose actions GitHub maintains; an unpinned ref there is a smaller risk. */
const githubOwners: ReadonlySet<string> = new Set(['actions', 'github']);

/**
 * Event fields an outside contributor controls (GitHub's script-injection guidance). Inside a
 * `run:` script they are pasted in before the shell parses it.
 */
const untrustedExpression = new RegExp(
  String.raw`\bgithub\.(?:head_ref|event\.(?:` +
    [
      String.raw`issue\.(?:title|body)`,
      String.raw`pull_request\.(?:title|body|head\.(?:ref|label|repo\.default_branch))`,
      String.raw`(?:comment|review|review_comment)\.body`,
      String.raw`discussion\.(?:title|body)`,
      String.raw`pages\.[^.\s]+\.page_name`,
      String.raw`commits\.[^.\s]+\.(?:message|author\.(?:email|name))`,
      String.raw`head_commit\.(?:message|author\.(?:email|name))`,
      String.raw`workflow_run\.(?:head_branch|display_title|head_commit\.message)`,
    ].join('|') +
    String.raw`))\b`,
  'u',
);

/** A checkout `ref` that points at the code of the pull request (or run) that triggered it. */
const untrustedCheckoutRef =
  /github\.event\.pull_request\.head\.(?:sha|ref)|github\.head_ref|github\.event\.workflow_run\.head_(?:sha|branch)|refs\/pull\//u;

const expressionPattern = /\$\{\{([^}]*)\}\}/gu;

const secretEchoPattern = /\b(?:echo|printf)\b[^\n]*\$\{\{\s*secrets\./u;

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function recordOf(value: unknown): Readonly<Record<string, unknown>> {
  return isRecord(value) ? value : {};
}

function toStep(value: unknown): Step | undefined {
  if (!isRecord(value)) return undefined;
  const { uses, run } = value;
  return {
    ...(typeof uses === 'string' ? { uses } : {}),
    ...(typeof run === 'string' ? { run } : {}),
    with: recordOf(value['with']),
    env: recordOf(value['env']),
  };
}

function stepsOf(value: unknown): ReadonlyArray<Step> {
  if (!Array.isArray(value)) return [];
  return value.map((entry) => toStep(entry)).filter((step) => step !== undefined);
}

function isActionsFilePath(filePath: string): 'workflow' | 'action' | undefined {
  if (/^\.github\/workflows\/[^/]+\.ya?ml$/u.test(filePath)) return 'workflow';
  if (/(?:^|\/)action\.ya?ml$/u.test(filePath)) return 'action';
  return undefined;
}

/** The ref after `@` in a `uses:` value, or undefined for a local action. */
function usesReference(uses: string): { readonly isLocal: boolean; readonly ref?: string } {
  if (uses.startsWith('./')) return { isLocal: true };
  if (uses.startsWith('docker://')) {
    return uses.includes('@sha256:') ? { isLocal: false, ref: 'sha256' } : { isLocal: false };
  }
  const atIndex = uses.lastIndexOf('@');
  return atIndex === -1 ? { isLocal: false } : { isLocal: false, ref: uses.slice(atIndex + 1) };
}

function isPinned(uses: string): boolean {
  const { isLocal, ref } = usesReference(uses);
  if (isLocal) return true;
  return ref === 'sha256' || (ref !== undefined && fullCommitSha.test(ref));
}

function isGithubOwned(uses: string): boolean {
  return githubOwners.has(uses.split('/', 1)[0] ?? '');
}

function isCheckout(step: Step): boolean {
  return step.uses?.startsWith('actions/checkout@') === true;
}

function triggersOf(document: Readonly<Record<string, unknown>>): ReadonlyArray<string> {
  const triggers = document['on'];
  if (typeof triggers === 'string') return [triggers];
  if (Array.isArray(triggers)) {
    return triggers.filter((trigger): trigger is string => typeof trigger === 'string');
  }
  return Object.keys(recordOf(triggers));
}

function mentionsSecret(values: Readonly<Record<string, unknown>>): boolean {
  return Object.values(values).some(
    (value) => typeof value === 'string' && /\$\{\{[^}]*\bsecrets\./u.test(value),
  );
}

/**
 * Finds the line of each occurrence of a text in document order, so repeated identical steps
 * (two `uses: actions/checkout@v4`) each point at their own line.
 */
class LineLocator {
  private readonly lines: ReadonlyArray<string>;
  private readonly lastLineByText = new Map<string, number>();

  public constructor(content: string) {
    this.lines = content.split('\n');
  }

  public next(text: string): number | undefined {
    const startIndex = this.lastLineByText.get(text) ?? 0;
    const index = this.lines.findIndex(
      (line, lineIndex) => lineIndex >= startIndex && line.includes(text),
    );
    if (index === -1) return this.lastLineByText.has(text) ? startIndex : undefined;
    this.lastLineByText.set(text, index + 1);
    return index + 1;
  }
}

/** Checks one workflow or composite action and collects its issues. */
class ActionsFileAnalysis {
  public readonly issues: Array<AuditIssue> = [];
  private readonly locator: LineLocator;

  public constructor(private readonly file: ActionsFile) {
    this.locator = new LineLocator(file.content);
  }

  public run(): ReadonlyArray<AuditIssue> {
    const { document } = this.file;
    if (this.file.kind === 'action') {
      this.checkSteps(stepsOf(recordOf(document['runs'])['steps']), false);
      return this.issues;
    }

    const isPullRequestTarget = triggersOf(document).some(
      (trigger) => trigger === 'pull_request_target' || trigger === 'workflow_run',
    );
    const jobs = recordOf(document['jobs']);
    this.checkPermissions(document, jobs);
    for (const job of Object.values(jobs)) {
      const jobRecord = recordOf(job);
      const reusableWorkflow = jobRecord['uses'];
      if (typeof reusableWorkflow === 'string') {
        this.checkUses(reusableWorkflow, { with: recordOf(jobRecord['with']), env: {} });
      }
      this.checkSteps(stepsOf(jobRecord['steps']), isPullRequestTarget);
    }
    return this.issues;
  }

  private add(
    severity: Severity,
    message: string,
    recommendation: string,
    lineText?: string,
    snippet?: string,
  ): void {
    const line = lineText === undefined ? undefined : this.locator.next(lineText);
    this.issues.push({
      severity,
      message,
      filePath: this.file.filePath,
      ...(line === undefined ? {} : { line }),
      ...(snippet === undefined ? {} : { snippet }),
      recommendation,
    });
  }

  private checkPermissions(
    document: Readonly<Record<string, unknown>>,
    jobs: Readonly<Record<string, unknown>>,
  ): void {
    const topLevel = document['permissions'];
    if (topLevel === 'write-all') {
      this.add(
        'high',
        'Workflow grants the GITHUB_TOKEN write access to everything (`permissions: write-all`)',
        'Grant only the scopes the jobs need, for example `permissions: { contents: read }`, and widen per job.',
        'write-all',
      );
    }
    const jobsWithoutPermissions: Array<string> = [];
    for (const [jobId, job] of Object.entries(jobs)) {
      const permissions = recordOf(job)['permissions'];
      if (permissions === 'write-all') {
        this.add(
          'high',
          `Job \`${jobId}\` grants the GITHUB_TOKEN write access to everything (\`permissions: write-all\`)`,
          'List only the scopes this job needs.',
          'write-all',
        );
      }
      if (permissions === undefined) jobsWithoutPermissions.push(jobId);
    }
    if (topLevel === undefined && jobsWithoutPermissions.length > 0) {
      const jobList = jobsWithoutPermissions.map((jobId) => `\`${jobId}\``).join(', ');
      this.add(
        'medium',
        `No \`permissions\` set for ${jobList}: the GITHUB_TOKEN gets the repository default, which can be read-write`,
        'Add a top-level `permissions: { contents: read }` and grant more per job only where needed.',
        'jobs:',
      );
    }
  }

  private checkSteps(steps: ReadonlyArray<Step>, isPullRequestTarget: boolean): void {
    for (const step of steps) {
      if (step.uses !== undefined) this.checkUses(step.uses, step);
      if (isCheckout(step)) this.checkCheckout(step, isPullRequestTarget);
      if (step.run !== undefined) this.checkRun(step.run);
      const script = step.with['script'];
      if (step.uses?.startsWith('actions/github-script@') === true && typeof script === 'string') {
        this.checkRun(script);
      }
    }
  }

  private checkUses(uses: string, step: Step): void {
    if (isPinned(uses)) return;
    const isGithub = isGithubOwned(uses);
    this.add(
      isGithub ? 'low' : 'medium',
      `\`${uses}\` is not pinned to a full commit SHA`,
      'Pin the action to the full 40-character commit SHA of a release (keep the version in a comment) so a moved tag or branch cannot change the code that runs.',
      uses,
      `uses: ${uses}`,
    );
    if (!isGithub && (mentionsSecret(step.with) || mentionsSecret(step.env))) {
      this.add(
        'high',
        `A secret is passed to \`${uses}\`, which is not pinned to a commit SHA`,
        'Pin the action to a full commit SHA before giving it secrets, or pass the secret only to steps you control.',
        uses,
      );
    }
  }

  private checkCheckout(step: Step, isPullRequestTarget: boolean): void {
    const ref = step.with['ref'];
    const repository = step.with['repository'];
    if (isPullRequestTarget && typeof ref === 'string' && untrustedCheckoutRef.test(ref)) {
      this.add(
        'critical',
        'Privileged workflow (`pull_request_target` / `workflow_run`) checks out the pull request code',
        'Do not check out or run pull request code in a privileged workflow. Use `pull_request` for builds, or split the work so the privileged part only consumes artifacts.',
        ref,
        `ref: ${ref}`,
      );
    }
    const isOtherRepository =
      typeof repository === 'string' && !/github\.repository\s*\}\}/u.test(repository);
    if (isOtherRepository && (typeof ref !== 'string' || !fullCommitSha.test(ref))) {
      const refText = typeof ref === 'string' ? `\`${ref}\`` : 'its default branch';
      this.add(
        'medium',
        `Checks out \`${repository}\` at ${refText}, a ref that can move`,
        'Check out other repositories at a full commit SHA (or the ref the caller pinned) before running their code.',
        typeof ref === 'string' ? ref : repository,
      );
    }
  }

  private checkRun(script: string): void {
    for (const match of script.matchAll(expressionPattern)) {
      const expression = match[1]?.trim() ?? '';
      if (!untrustedExpression.test(expression)) continue;
      this.add(
        'high',
        `Script injection: \`${expression}\` is expanded into a script`,
        'Set an environment variable from the expression in the step\'s `env:` and reference it quoted (`"$TITLE"`) in the script, so the shell treats it as data.',
        match[0],
        match[0],
      );
    }
    for (const line of script.split('\n')) {
      if (!secretEchoPattern.test(line)) continue;
      this.add(
        'high',
        'A secret is printed in a `run:` script',
        'Do not echo secrets; GitHub masks only exact matches, so transformed or partial values end up in the log.',
        line.trim(),
        line.trim(),
      );
    }
  }
}

async function loadActionsFile(
  context: AuditContext,
  filePath: string,
): Promise<ActionsFile | undefined> {
  const kind = isActionsFilePath(filePath);
  if (kind === undefined) return undefined;
  try {
    const content = await context.readFile(filePath);
    const document: unknown = parseYaml(content);
    return isRecord(document) ? { filePath, kind, content, document } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Analyses GitHub Actions workflows and composite actions for supply-chain and injection
 * risks: unpinned actions, privileged workflows that run pull request code, broad token
 * permissions, script injection and leaked secrets.
 */
export class ActionsSecurityAspect implements AuditAspect {
  public readonly id = 'actions-security' as AspectId;
  public readonly name = 'GitHub Actions Security';

  public async run(context: AuditContext): Promise<AspectResult> {
    let filePaths = context.files.filter((filePath) => isActionsFilePath(filePath) !== undefined);
    if (context.isPullRequestMode) {
      const changedFiles = new Set(await context.getChangedFiles());
      filePaths = filePaths.filter((filePath) => changedFiles.has(filePath));
    }
    if (filePaths.length === 0) {
      return this.result(
        100,
        context.isPullRequestMode
          ? 'No GitHub Actions workflow changes in this PR.'
          : 'No GitHub Actions workflows found.',
        'Looked for `.github/workflows/*.yml` and `action.yml` files.',
        [],
      );
    }

    const issues: Array<AuditIssue> = [];
    const detailLines: Array<string> = [];
    for (const filePath of filePaths) {
      const file = await loadActionsFile(context, filePath);
      if (file === undefined) {
        detailLines.push(`- \`${filePath}\`: could not be read or parsed.`);
        continue;
      }
      const fileIssues = new ActionsFileAnalysis(file).run();
      issues.push(...fileIssues);
      detailLines.push(`- \`${filePath}\`: ${fileIssues.length.toString()} issue(s).`);
    }

    const penalty = issues.reduce((total, issue) => total + severityPenalty[issue.severity], 0);
    const summary =
      issues.length === 0
        ? `${filePaths.length.toString()} workflow file(s) checked; no issues found.`
        : `Found ${issues.length.toString()} GitHub Actions security issue(s) in ${filePaths.length.toString()} file(s).`;
    return this.result(Math.max(0, 100 - penalty), summary, detailLines.join('\n'), issues);
  }

  private result(
    score: number,
    summary: string,
    details: string,
    issues: ReadonlyArray<AuditIssue>,
  ): AspectResult {
    return { aspectId: this.id, aspectName: this.name, score, summary, details, issues };
  }
}
