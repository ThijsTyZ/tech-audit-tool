import { parse as parseYaml } from 'yaml';

import {
  type AspectId,
  type AspectResult,
  type AuditAspect,
  type AuditContext,
  type AuditIssue,
  type Severity,
} from '../../types';
import { toRelativePosixPath } from '../../utils/fileFilters';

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

/** One element of an event array: `.0`, `.*` or `[0]`. */
const arrayElement = String.raw`(?:\.[^.\s[\]]+|\[[^\]]*\])`;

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
      String.raw`pages${arrayElement}\.page_name`,
      String.raw`commits${arrayElement}\.(?:message|author\.(?:email|name))`,
      String.raw`head_commit\.(?:message|author\.(?:email|name))`,
      String.raw`workflow_run\.(?:head_branch|display_title|head_commit\.message)`,
    ].join('|') +
    String.raw`))\b`,
  'u',
);

/** A checkout `ref` that points at the code of the pull request (or run) that triggered it. */
const untrustedCheckoutRef =
  /github\.event\.pull_request\.head\.(?:sha|ref)|github\.head_ref|github\.event\.workflow_run\.head_(?:sha|branch)|refs\/pull\//u;

const secretEchoPattern = /\b(?:echo|printf)\b[^\n]*\$\{\{\s*secrets\./u;

interface Expression {
  /** The whole `${{ … }}` text, as it appears in the file. */
  readonly text: string;
  /** The expression between the braces, trimmed. */
  readonly body: string;
}

/**
 * The `${{ … }}` expressions in a script. A closing `}}` inside a single-quoted expression
 * string (`format('{0}}', …)`) does not end the expression.
 */
function expressionsIn(script: string): ReadonlyArray<Expression> {
  const expressions: Array<Expression> = [];
  let start = script.indexOf('${{');
  while (start !== -1) {
    let isInString = false;
    let end = -1;
    for (let index = start + 3; index < script.length - 1; index += 1) {
      const character = script[index];
      if (character === "'") isInString = !isInString;
      else if (!isInString && character === '}' && script[index + 1] === '}') {
        end = index;
        break;
      }
    }
    if (end === -1) break;
    expressions.push({
      text: script.slice(start, end + 2),
      body: script.slice(start + 3, end).trim(),
    });
    start = script.indexOf('${{', end + 2);
  }
  return expressions;
}

/**
 * Whether an expression evaluates to a boolean, so the untrusted text it reads never reaches the
 * script: a top-level comparison, a negation or a single `contains`/`startsWith`/`endsWith` call.
 * `&&` and `||` return one of their operands, so they are never treated as boolean.
 */
function hasBalancedParentheses(text: string): boolean {
  let depth = 0;
  for (const character of text) {
    if (character === '(') depth += 1;
    if (character === ')') depth -= 1;
    if (depth < 0) return false;
  }
  return depth === 0;
}

/** Removes parentheses that wrap the whole expression: `((a == b))` → `a == b`. */
function unwrapParentheses(text: string): string {
  let unwrapped = text.trim();
  while (
    unwrapped.startsWith('(') &&
    unwrapped.endsWith(')') &&
    hasBalancedParentheses(unwrapped.slice(1, -1))
  ) {
    unwrapped = unwrapped.slice(1, -1).trim();
  }
  return unwrapped;
}

function isBooleanExpression(body: string): boolean {
  const withoutStrings = unwrapParentheses(body.replaceAll(/'(?:[^']|'')*'/gu, "''"));
  if (withoutStrings.includes('&&') || withoutStrings.includes('||')) return false;
  // A comparison only decides the result when it is not nested inside a call or an index:
  // `format('{0} {1}', title, number > 0)` still returns the title.
  let topLevel = withoutStrings;
  let previous = '';
  while (topLevel !== previous) {
    previous = topLevel;
    topLevel = topLevel.replaceAll(/\([^()]*\)|\[[^[\]]*\]/gu, '');
  }
  if (topLevel.startsWith('!') || /[=!<>]=|[<>]/u.test(topLevel)) return true;
  const call = /^(?:contains|startsWith|endsWith)\s*\((.*)\)$/isu.exec(withoutStrings);
  return call !== null && hasBalancedParentheses(call[1] ?? '');
}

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

/** Whether `uses:` points at code that cannot change: a commit SHA, a digest or a local path. */
function isPinned(uses: string): boolean {
  if (uses.startsWith('./')) return true;
  if (uses.startsWith('docker://')) return /@sha256:[\da-f]{64}$/iu.test(uses);
  const atIndex = uses.lastIndexOf('@');
  return atIndex !== -1 && fullCommitSha.test(uses.slice(atIndex + 1));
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
      this.checkSteps(stepsOf(recordOf(document['runs'])['steps']), false, {});
      return this.issues;
    }

    const isPullRequestTarget = triggersOf(document).some(
      (trigger) => trigger === 'pull_request_target' || trigger === 'workflow_run',
    );
    const jobs = recordOf(document['jobs']);
    const workflowEnvironment = recordOf(document['env']);
    this.checkPermissions(document, jobs);
    for (const job of Object.values(jobs)) {
      const jobRecord = recordOf(job);
      // Steps inherit the workflow's and the job's `env:`, so an action sees those secrets too.
      const jobEnvironment = { ...workflowEnvironment, ...recordOf(jobRecord['env']) };
      const reusableWorkflow = jobRecord['uses'];
      if (typeof reusableWorkflow === 'string') {
        const secrets = recordOf(jobRecord['secrets']);
        this.checkUses(reusableWorkflow, { ...recordOf(jobRecord['with']), ...secrets }, {});
      }
      this.checkSteps(stepsOf(jobRecord['steps']), isPullRequestTarget, jobEnvironment);
    }
    return this.issues;
  }

  private add(
    severity: Severity,
    message: string,
    recommendation: string,
    line: number | undefined,
    snippet?: string,
  ): void {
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
        this.locator.next('write-all'),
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
          this.locator.next('write-all'),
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
        this.locator.next('jobs:'),
      );
    }
  }

  private checkSteps(
    steps: ReadonlyArray<Step>,
    isPullRequestTarget: boolean,
    jobEnvironment: Readonly<Record<string, unknown>>,
  ): void {
    for (const step of steps) {
      if (step.uses !== undefined) {
        this.checkUses(step.uses, step.with, { ...jobEnvironment, ...step.env });
      }
      if (isCheckout(step)) this.checkCheckout(step, isPullRequestTarget);
      if (step.run !== undefined) this.checkRun(step.run);
      const script = step.with['script'];
      if (step.uses?.startsWith('actions/github-script@') === true && typeof script === 'string') {
        this.checkRun(script);
      }
    }
  }

  private checkUses(
    uses: string,
    inputs: Readonly<Record<string, unknown>>,
    environment: Readonly<Record<string, unknown>>,
  ): void {
    if (isPinned(uses)) return;
    const isGithub = isGithubOwned(uses);
    // One location per step: its pinning and secret findings point at the same `uses:` line.
    const line = this.locator.next(uses);
    this.add(
      isGithub ? 'low' : 'medium',
      `\`${uses}\` is not pinned to a full commit SHA`,
      'Pin the action to the full 40-character commit SHA of a release (keep the version in a comment) so a moved tag or branch cannot change the code that runs.',
      line,
      `uses: ${uses}`,
    );
    if (!isGithub && (mentionsSecret(inputs) || mentionsSecret(environment))) {
      this.add(
        'high',
        `A secret is passed to \`${uses}\`, which is not pinned to a commit SHA`,
        'Pin the action to a full commit SHA before giving it secrets, or pass the secret only to steps you control.',
        line,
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
        this.locator.next(ref),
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
        this.locator.next(typeof ref === 'string' ? ref : repository),
      );
    }
  }

  private checkRun(script: string): void {
    for (const expression of expressionsIn(script)) {
      if (!untrustedExpression.test(expression.body) || isBooleanExpression(expression.body)) {
        continue;
      }
      this.add(
        'high',
        `Script injection: \`${expression.body}\` is expanded into a script`,
        'Set an environment variable from the expression in the step\'s `env:` and reference it quoted (`"$TITLE"`) in the script, so the shell treats it as data.',
        this.locator.next(expression.text),
        expression.text,
      );
    }
    for (const line of script.split('\n')) {
      if (!secretEchoPattern.test(line)) continue;
      this.add(
        'high',
        'A secret is printed in a `run:` script',
        'Do not echo secrets; GitHub masks only exact matches, so transformed or partial values end up in the log.',
        this.locator.next(line.trim()),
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
      // getChangedFiles returns absolute paths; context.files are project-relative.
      const changedPaths = await context.getChangedFiles();
      const changedFiles = new Set(
        changedPaths.map((filePath) => toRelativePosixPath(filePath, context.projectRoot)),
      );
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
