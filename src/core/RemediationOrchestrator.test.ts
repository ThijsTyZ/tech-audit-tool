import { describe, expect, it, vi } from 'vitest';

import {
  type RemediationGuardrails,
  type VerificationCommandResult,
  buildRemediationPullRequestBody,
  defaultRemediationGuardrails,
  describeRejectionReason,
  resolveRemediationGuardrails,
  resolveVerificationCommands,
  runRemediation,
  runVerification,
  selectRemediableSuggestions,
} from './RemediationOrchestrator';
import {
  type Confidence,
  type FixSuggestion,
  type FixSuggestionsResult,
  type Severity,
} from '../types';
import { type CommandRunner } from '../utils/fixPullRequest';

const projectRoot = '/repo';

function createSuggestion(
  overrides: {
    readonly filePath?: string;
    readonly severity?: Severity;
    readonly confidence?: Confidence;
    readonly message?: string;
    readonly originalCode?: string;
    readonly suggestedCode?: string;
  } = {},
): FixSuggestion {
  return {
    filePath: overrides.filePath ?? 'src/example.ts',
    issue: {
      severity: overrides.severity ?? 'high',
      message: overrides.message ?? 'Example issue',
      ...(overrides.confidence === undefined ? {} : { confidence: overrides.confidence }),
    },
    originalCode: overrides.originalCode ?? 'const a = 1;',
    suggestedCode: overrides.suggestedCode ?? 'const a = 2;',
    explanation: 'Bump the value.',
  };
}

function createFixResult(suggestions: ReadonlyArray<FixSuggestion>): FixSuggestionsResult {
  return {
    projectName: 'demo',
    timestamp: '2026-01-01T00:00:00.000Z',
    suggestions,
    totalIssuesProcessed: suggestions.length,
    totalSuggestionsGenerated: suggestions.length,
  };
}

function createIo(files: Map<string, string>): {
  readonly readFile: (filePath: string) => Promise<string>;
  readonly writeFile: (filePath: string, content: string) => Promise<void>;
} {
  return {
    readFile: async (filePath: string): Promise<string> => {
      const content = files.get(filePath);
      if (content === undefined) {
        throw new Error(`missing ${filePath}`);
      }
      return content;
    },
    writeFile: async (filePath: string, content: string): Promise<void> => {
      files.set(filePath, content);
    },
  };
}

function createGuardrails(overrides: Partial<RemediationGuardrails> = {}): RemediationGuardrails {
  return { ...defaultRemediationGuardrails, ...overrides };
}

describe('resolveRemediationGuardrails', () => {
  it('prefers CLI overrides over config and defaults', () => {
    const guardrails = resolveRemediationGuardrails(
      { minSeverity: 'low', maxFixes: 5 },
      { minSeverity: 'critical' },
    );

    expect(guardrails.minSeverity).toBe('critical');
    expect(guardrails.maxFixes).toBe(5);
    expect(guardrails.maxFiles).toBe(defaultRemediationGuardrails.maxFiles);
  });

  it('keeps configured exclude paths separate from the built-in deny list', () => {
    const guardrails = resolveRemediationGuardrails({ excludePaths: ['src/generated/**'] });

    expect(guardrails.excludePaths).toEqual(['src/generated/**']);
  });

  it('leaves verifyCommands unset when neither config nor flags provide one', () => {
    expect(resolveRemediationGuardrails().verifyCommands).toBeUndefined();
  });
});

describe('resolveVerificationCommands', () => {
  it('falls back to the quality scripts the project defines', () => {
    const commands = resolveVerificationCommands(createGuardrails(), {
      lint: 'eslint src',
      'type-check': 'tsc --noEmit',
      test: 'vitest run',
      build: 'tsc',
    });

    expect(commands).toEqual(['npm run lint', 'npm run type-check', 'npm run test']);
  });

  it('treats an explicitly empty list as "verify nothing"', () => {
    const commands = resolveVerificationCommands(createGuardrails({ verifyCommands: [] }), {
      test: 'vitest run',
    });

    expect(commands).toEqual([]);
  });

  it('returns nothing when verification is disabled', () => {
    const commands = resolveVerificationCommands(
      createGuardrails({ isVerificationEnabled: false, verifyCommands: ['npm test'] }),
      { test: 'vitest run' },
    );

    expect(commands).toEqual([]);
  });

  it('keeps explicitly configured commands', () => {
    const commands = resolveVerificationCommands(
      createGuardrails({ verifyCommands: ['make check'] }),
      { lint: 'eslint src' },
    );

    expect(commands).toEqual(['make check']);
  });
});

describe('selectRemediableSuggestions', () => {
  it('rejects suggestions below the severity and confidence thresholds', () => {
    const lowSeverity = createSuggestion({ severity: 'low', message: 'low severity' });
    const lowConfidence = createSuggestion({ confidence: 'low', message: 'low confidence' });
    const eligible = createSuggestion({ severity: 'critical', confidence: 'high' });

    const selection = selectRemediableSuggestions(
      [lowSeverity, lowConfidence, eligible],
      createGuardrails(),
      projectRoot,
    );

    expect(selection.selected).toEqual([eligible]);
    expect(selection.rejected.map((rejected) => rejected.reason)).toEqual([
      'below-min-confidence',
      'below-min-severity',
    ]);
  });

  it('never edits denied paths', () => {
    const selection = selectRemediableSuggestions(
      [
        createSuggestion({ filePath: 'package-lock.json' }),
        createSuggestion({ filePath: '.github/workflows/release.yml' }),
        createSuggestion({ filePath: 'db/migrations/001_init.sql' }),
        createSuggestion({ filePath: '/outside/other.ts' }),
      ],
      createGuardrails(),
      projectRoot,
    );

    expect(selection.selected).toEqual([]);
    expect(selection.rejected.every((rejected) => rejected.reason === 'excluded-path')).toBe(true);
  });

  it('ignores a configured negation that would unignore a built-in protected path', () => {
    const selection = selectRemediableSuggestions(
      [createSuggestion({ filePath: 'package-lock.json' })],
      createGuardrails({ excludePaths: ['!package-lock.json'] }),
      projectRoot,
    );

    expect(selection.selected).toEqual([]);
    expect(selection.rejected[0]?.reason).toBe('excluded-path');
  });

  it('rejects a path that escapes the project through internal .. segments', () => {
    const selection = selectRemediableSuggestions(
      [createSuggestion({ filePath: 'src/../../outside.ts' })],
      createGuardrails(),
      projectRoot,
    );

    expect(selection.selected).toEqual([]);
    expect(selection.rejected[0]?.reason).toBe('excluded-path');
  });

  it('matches deny patterns against the normalized path', () => {
    const selection = selectRemediableSuggestions(
      [createSuggestion({ filePath: 'src/../package-lock.json' })],
      createGuardrails(),
      projectRoot,
    );

    expect(selection.selected).toEqual([]);
    expect(selection.rejected[0]?.reason).toBe('excluded-path');
  });

  it('applies configured deny patterns on top of the built-in list', () => {
    const selection = selectRemediableSuggestions(
      [createSuggestion({ filePath: 'src/generated/api.ts' })],
      createGuardrails({ excludePaths: ['src/generated/**'] }),
      projectRoot,
    );

    expect(selection.selected).toEqual([]);
    expect(selection.rejected[0]?.reason).toBe('excluded-path');
  });

  it('rejects a fix that rewrites more lines than the per-fix budget allows', () => {
    const large = createSuggestion({
      originalCode: Array.from({ length: 12 }, (_, index) => `const a${String(index)} = 1;`).join(
        '\n',
      ),
    });

    const selection = selectRemediableSuggestions(
      [large],
      createGuardrails({ maxChangedLinesPerFix: 10 }),
      projectRoot,
    );

    expect(selection.selected).toEqual([]);
    expect(selection.rejected[0]?.reason).toBe('fix-too-large');
  });

  it('spends the fix budget on the most severe issues first', () => {
    const medium = createSuggestion({ severity: 'medium', message: 'medium' });
    const critical = createSuggestion({ severity: 'critical', message: 'critical' });

    const selection = selectRemediableSuggestions(
      [medium, critical],
      createGuardrails({ maxFixes: 1 }),
      projectRoot,
    );

    expect(selection.selected).toEqual([critical]);
    expect(selection.rejected[0]?.reason).toBe('fix-budget-reached');
  });

  it('caps the number of files touched', () => {
    const selection = selectRemediableSuggestions(
      [
        createSuggestion({ filePath: 'src/a.ts' }),
        createSuggestion({ filePath: 'src/b.ts' }),
        createSuggestion({ filePath: 'src/c.ts' }),
      ],
      createGuardrails({ maxFiles: 2 }),
      projectRoot,
    );

    expect(selection.selected).toHaveLength(2);
    expect(selection.rejected[0]?.reason).toBe('file-budget-reached');
  });

  it('accepts a clean, in-scope, high-confidence fix', () => {
    const selection = selectRemediableSuggestions(
      [createSuggestion({ filePath: 'src/clean.ts', severity: 'high', confidence: 'high' })],
      createGuardrails(),
      projectRoot,
    );

    expect(selection.selected).toHaveLength(1);
    expect(selection.rejected).toEqual([]);
  });
});

describe('runVerification', () => {
  it('stops at the first failing command', () => {
    const run = vi.fn(
      (command: string): VerificationCommandResult => ({
        command,
        isSuccess: command !== 'npm run lint',
        output: '',
      }),
    );

    const verification = runVerification(['npm run lint', 'npm run test'], projectRoot, { run });

    expect(verification.isSuccess).toBe(false);
    expect(verification.commands).toHaveLength(1);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('runRemediation', () => {
  const successRunner = {
    run: (command: string): VerificationCommandResult => ({
      command,
      isSuccess: true,
      output: 'ok',
    }),
  };

  it('applies eligible fixes and opens a pull request that links back to the audit', async () => {
    const files = new Map<string, string>([
      ['src/example.ts', 'const header = 0;\nconst a = 1;\nconst footer = 3;\n'],
    ]);
    const commands: Array<ReadonlyArray<string>> = [];
    const gitRunner: CommandRunner = {
      run: (command, commandArguments): string => {
        commands.push([command, ...commandArguments]);
        if (command === 'git' && commandArguments[0] === 'rev-parse') {
          return 'main';
        }
        if (command === 'gh') {
          return 'https://github.com/acme/demo/pull/42';
        }
        return '';
      },
    };

    const result = await runRemediation({
      fixResult: createFixResult([createSuggestion({ confidence: 'high' })]),
      projectRoot,
      guardrails: createGuardrails({ verifyCommands: ['npm run test'] }),
      io: createIo(files),
      shouldOpenPullRequest: true,
      auditContext: {
        projectName: 'demo',
        timestamp: '2026-01-01T00:00:00.000Z',
        overallScore: 71,
        sourcePullRequestNumber: 7,
      },
      verificationRunner: successRunner,
      gitRunner,
    });

    expect(result.status).toBe('pull-request-opened');
    expect(result.applied).toHaveLength(1);
    expect(result.didRevert).toBe(false);
    expect(result.verification?.isSuccess).toBe(true);
    expect(result.pullRequest?.pullRequestUrl).toBe('https://github.com/acme/demo/pull/42');
    expect(files.get('src/example.ts')).toBe(
      'const header = 0;\nconst a = 2;\nconst footer = 3;\n',
    );

    const pullRequestCommand = commands.find((entry) => entry[0] === 'gh');
    const body = pullRequestCommand?.at(-1) ?? '';
    expect(body).toContain('Addresses issues reported on #7');
    expect(body).toContain('✅ `npm run test`');
  });

  it('rolls back every applied fix when verification fails and opens no pull request', async () => {
    const files = new Map<string, string>([
      ['src/example.ts', 'const header = 0;\nconst a = 1;\nconst footer = 3;\n'],
    ]);
    const gitRunner: CommandRunner = { run: vi.fn(() => '') };

    const result = await runRemediation({
      fixResult: createFixResult([createSuggestion({ confidence: 'high' })]),
      projectRoot,
      guardrails: createGuardrails({ verifyCommands: ['npm run test'] }),
      io: createIo(files),
      shouldOpenPullRequest: true,
      auditContext: { projectName: 'demo', timestamp: '2026-01-01T00:00:00.000Z' },
      verificationRunner: {
        run: (command): VerificationCommandResult => ({
          command,
          isSuccess: false,
          output: '1 test failed',
        }),
      },
      gitRunner,
    });

    expect(result.status).toBe('verification-failed');
    expect(result.didRevert).toBe(true);
    expect(files.get('src/example.ts')).toBe(
      'const header = 0;\nconst a = 1;\nconst footer = 3;\n',
    );
    expect(gitRunner.run).not.toHaveBeenCalled();
    expect(result.warning).toContain('rolled back');
  });

  it('reports when no suggestion survives the guardrails', async () => {
    const files = new Map<string, string>([
      ['src/example.ts', 'const header = 0;\nconst a = 1;\nconst footer = 3;\n'],
    ]);

    const result = await runRemediation({
      fixResult: createFixResult([createSuggestion({ severity: 'info' })]),
      projectRoot,
      guardrails: createGuardrails(),
      io: createIo(files),
      shouldOpenPullRequest: true,
      auditContext: { projectName: 'demo', timestamp: '2026-01-01T00:00:00.000Z' },
      verificationRunner: successRunner,
    });

    expect(result.status).toBe('no-eligible-fixes');
    expect(result.rejected).toHaveLength(1);
    expect(files.get('src/example.ts')).toBe(
      'const header = 0;\nconst a = 1;\nconst footer = 3;\n',
    );
  });

  it('reports when eligible fixes cannot be applied safely', async () => {
    const files = new Map<string, string>([
      ['src/example.ts', 'const header = 0;\nconst different = 1;\nconst footer = 3;\n'],
    ]);

    const result = await runRemediation({
      fixResult: createFixResult([createSuggestion({ confidence: 'high' })]),
      projectRoot,
      guardrails: createGuardrails(),
      io: createIo(files),
      shouldOpenPullRequest: false,
      auditContext: { projectName: 'demo', timestamp: '2026-01-01T00:00:00.000Z' },
      verificationRunner: successRunner,
    });

    expect(result.status).toBe('no-fixes-applied');
    expect(result.skipped[0]?.reason).toBe('code-not-found');
  });

  it('leaves verified fixes in the working tree when no pull request is requested', async () => {
    const files = new Map<string, string>([
      ['src/example.ts', 'const header = 0;\nconst a = 1;\nconst footer = 3;\n'],
    ]);

    const result = await runRemediation({
      fixResult: createFixResult([createSuggestion({ confidence: 'high' })]),
      projectRoot,
      guardrails: createGuardrails({ verifyCommands: ['npm run lint'] }),
      io: createIo(files),
      shouldOpenPullRequest: false,
      auditContext: { projectName: 'demo', timestamp: '2026-01-01T00:00:00.000Z' },
      verificationRunner: successRunner,
    });

    expect(result.status).toBe('applied');
    expect(files.get('src/example.ts')).toBe(
      'const header = 0;\nconst a = 2;\nconst footer = 3;\n',
    );
  });

  it('keeps the fixes and warns when the pull request cannot be opened', async () => {
    const files = new Map<string, string>([
      ['src/example.ts', 'const header = 0;\nconst a = 1;\nconst footer = 3;\n'],
    ]);
    const gitRunner: CommandRunner = {
      run: (command, commandArguments): string => {
        if (command === 'git' && commandArguments[0] === 'rev-parse') {
          return 'main';
        }
        if (command === 'git' && commandArguments[0] === 'push') {
          throw new Error('no remote');
        }
        return '';
      },
    };

    const result = await runRemediation({
      fixResult: createFixResult([createSuggestion({ confidence: 'high' })]),
      projectRoot,
      guardrails: createGuardrails({ isVerificationEnabled: false, verifyCommands: [] }),
      io: createIo(files),
      shouldOpenPullRequest: true,
      auditContext: { projectName: 'demo', timestamp: '2026-01-01T00:00:00.000Z' },
      gitRunner,
    });

    expect(result.status).toBe('pull-request-failed');
    expect(result.didRevert).toBe(false);
    expect(files.get('src/example.ts')).toBe(
      'const header = 0;\nconst a = 2;\nconst footer = 3;\n',
    );
    expect(result.warning).toContain('Failed to push');
  });
});

describe('buildRemediationPullRequestBody', () => {
  it('documents the guardrails, verification and untouched suggestions', () => {
    const suggestion = createSuggestion({ confidence: 'high' });

    const body = buildRemediationPullRequestBody({
      applied: [{ filePath: suggestion.filePath, suggestion }],
      skipped: [
        {
          filePath: 'src/other.ts',
          suggestion: createSuggestion({ filePath: 'src/other.ts', message: 'ambiguous' }),
          reason: 'ambiguous-match',
        },
      ],
      rejected: [
        {
          suggestion: createSuggestion({ filePath: 'src/low.ts', message: 'too small to matter' }),
          reason: 'below-min-severity',
        },
      ],
      guardrails: createGuardrails({ verifyCommands: ['npm run test'] }),
      verification: {
        isSuccess: true,
        commands: [{ command: 'npm run test', isSuccess: true, output: 'ok' }],
      },
      auditContext: {
        projectName: 'demo',
        timestamp: '2026-01-01T00:00:00.000Z',
        overallScore: 71,
        reportPath: 'audit-report.md',
      },
    });

    expect(body).toContain('A human must review every change before merging');
    expect(body).toContain('Overall score: 71/100');
    expect(body).toContain('Minimum severity: `medium`');
    expect(body).toContain('too small to matter');
    expect(body).toContain(describeRejectionReason('below-min-severity'));
    expect(body).toContain('the original code snippet appears more than once');
  });

  it('warns when nothing was verified', () => {
    const suggestion = createSuggestion();

    const body = buildRemediationPullRequestBody({
      applied: [{ filePath: suggestion.filePath, suggestion }],
      skipped: [],
      rejected: [],
      guardrails: createGuardrails({ isVerificationEnabled: false, verifyCommands: [] }),
      auditContext: { projectName: 'demo', timestamp: '2026-01-01T00:00:00.000Z' },
    });

    expect(body).toContain('No verification commands ran');
  });
});
