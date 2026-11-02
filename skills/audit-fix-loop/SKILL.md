---
name: audit-fix-loop
description: Run an audit-and-fix loop with the tech-audit MCP server — audit the project, fix the highest-value issue, verify, re-audit and repeat until a score target or an iteration limit is reached. Use when the user asks to raise the tech-audit score, fix audit issues, or types /audit-fix-loop [target=<score>] [max=<iterations>] [aspects=<id,id>] [base=<branch>] [path=<dir>].
---

# Audit-and-fix loop

Raise the project's tech-audit score one verified fix at a time:
**audit → pick the highest-value issue → fix → verify → re-audit → repeat.**

Every fix must leave the project green (its own lint, type-check, tests and build) and
must not lower the audit score. Never commit, push or open a PR unless the user asks.

## 0. Arguments

Parse `$ARGUMENTS` (all optional, `key=value`, any order):

| Argument  | Meaning                                                        | Default    |
| --------- | -------------------------------------------------------------- | ---------- |
| `target`  | Stop once the overall score is at or above this (0–100)        | `90`       |
| `max`     | Maximum number of fix iterations                               | `5`        |
| `aspects` | Comma-separated aspect ids to audit and fix (`aspectIds`)      | all        |
| `base`    | Audit only the changes against this branch (`pullRequestBase`) | full audit |
| `path`    | Project directory (`projectPath`)                              | cwd        |

Pass `aspects`, `base` and `path` to **every** `run_audit` call, so the scores of all
iterations are comparable. The server resolves `projectPath` per call and does not remember
the last audited directory, so also pass `path` as `projectPath` to every `list_issues`,
`explain_issue` and `suggest_fix` call, and run the verification commands in that directory.

## 1. Pre-flight

1. **MCP tools.** The tools come from the `tech-audit` MCP server
   (`mcp__tech-audit__run_audit`, `…__list_issues`, `…__explain_issue`, `…__suggest_fix`).
   If they are missing, stop and tell the user how to register the server:
   `claude mcp add tech-audit -- npx -y -p tech-audit-tool tech-audit-mcp`
   (or `node /path/to/tech-audit-tool/dist/bin/mcpServer.js` from a checkout), then restart
   the session.
2. **Working tree.** Run `git status --porcelain`. If there are uncommitted changes, tell the
   user and ask whether to continue: the loop's own changes must stay distinguishable from
   theirs. Rollbacks never use `git checkout`/`git restore` (that would also discard the
   user's edits and earlier fixes in the same file); they restore per-iteration snapshots
   instead (see 3c).
3. **Verification commands.** Detect the project's checks once and reuse them every
   iteration. From `package.json` scripts, in this order, take the ones that exist:
   `lint`, `type-check` (or `typecheck`, else `npx tsc --noEmit` when a `tsconfig.json`
   exists), `test`, `build`. Use the lockfile's package manager (`npm run`, `pnpm`, `yarn`).
   Other ecosystems: use their usual commands (e.g. `ruff check`, `pytest`). A `CLAUDE.md`
   that lists verification commands wins over detection.
4. **Green baseline.** Run the verification commands once before changing anything. If they
   already fail, report which ones and ask the user whether to continue; a check that was
   red at the start only has to stay no worse (same failures, no new ones).

## 2. Baseline audit

Call `run_audit` (keep `shouldUseCache` at its default `true`, so later audits are fast; the
cache lives by default in `.techaudit-cache.json` in the project root — it is not one of
your changes, never revert it, and suggest adding it to `.gitignore` if it is untracked).
Record the **baseline score**, the per-aspect scores and the issue counts. If the overall
score already meets `target`, report that and stop.

## 3. The loop

Repeat until a stop condition (section 4) holds. Keep a list of **attempted issues** (fixed,
reverted or skipped) so no issue is tried twice. Record each one by id **and** by aspect,
file, line and message: an id is `<fingerprint>` or, for repeats of an identical finding,
`<fingerprint>-2`, `-3`, … — those suffixes are renumbered on every audit, so once the first
occurrence is fixed the next one inherits its id. Treat ids that share a fingerprint as one
**group**: match attempted issues by aspect + file + message + nearest line, not by the
suffixed id.

### 3a. Pick the highest-value issue

Call `list_issues` (most severe first; use `severity: "medium"` first and widen to `low`
only when nothing fixable is left). It returns at most `limit` issues (default 50) plus the
`total` of matches: when `total` exceeds what was returned, call it again with a `limit` of at
least `total` (or narrow it with `aspectId` / `filePath`) before picking an issue or deciding
that nothing fixable is left. Choose the issue that gives the most score for the least
risk:

1. **Severity** — `critical` > `high` > `medium` > `low` > `info`.
2. **Weakest aspect** — among equal severity, prefer issues of the aspect with the lowest
   score: it has the most to gain.
3. **Locally fixable** — prefer issues with a `filePath` (and `line`) that can be fixed by a
   contained code change.
4. **Confidence** — prefer `high`-confidence issues over `low` ones.

Skip (and record as skipped, with the reason) issues that need a human decision instead of a
code change:

- secrets in git history (rotation and history rewrites are the owner's call);
- license choice, dependency **major** upgrades, framework migrations, API breaking changes;
- missing project infrastructure — no linter/formatter config, CI pipeline, git hooks, test
  setup, lockfile, README or AI-assistant config: setting these up adds dependencies and team
  conventions, so list them as recommendations unless the user asked for them;
- issues without a file that would need a project-wide refactor;
- issues you judge to be false positives — **do not mark them yourself**; list them in the
  final report with their id (it is the fingerprint used in
  `.techauditrc.falsepositives.json`) and your reasoning, so the user can decide.

### 3b. Understand it

Call `explain_issue` with the issue id: read the details, the recommendation and the code
around it, then read the surrounding file yourself. If an AI provider is configured,
`suggest_fix` gives a concrete proposal — treat it as a hint and check it against the actual
code; never apply it blindly. `suggest_fix` returning an error just means: fix it yourself.

### 3c. Fix

Before the first edit of the iteration, snapshot every file you are about to change (copy it
to a scratch directory, or keep its full content) and note the files you create. A rollback
in this iteration restores exactly these snapshots and deletes the created files, so earlier
verified fixes and the user's own edits in the same files survive.

Make the **smallest change that resolves the issue** and follows the project's conventions
(its `CLAUDE.md`, lint rules and surrounding code). Do not reformat unrelated code, do not
fix several issues in one iteration unless they are the same issue repeated in one file,
and do not silence the check (no blanket `eslint-disable`, `@ts-ignore`, `any`, deleted or
skipped tests, or config changes that only hide the finding).

### 3d. Verify

Run the verification commands from pre-flight. If a check fails because of the fix, repair
it (at most two attempts). Still red → **roll back** the iteration (restore the snapshots
from 3c, delete the files it created), record the issue as **reverted** with the failure,
then call `run_audit` once more: the server keeps the latest audit in memory, and the next
`list_issues`, the stop conditions and the final score must describe the restored code.

### 3e. Re-audit

Call `run_audit` again with the same arguments, then check:

- the fixed issue is gone from `list_issues` (use `filePath` and a `limit` of at least
  `total`). For a single-occurrence id this is simply the id disappearing — fingerprints
  ignore line numbers, so they survive unrelated edits. For a fingerprint group (see above)
  check that the group has one occurrence fewer, not that the suffixed id is gone;
- the overall score did not drop, and no new `critical`/`high` issue appeared in the files
  you touched;
- the fixed issue's aspect score went up. The overall score averages every aspect and often
  moves by only a point (or not at all) per fix, so the aspect score is the sharper signal.

If the score dropped or the fix introduced a new serious issue, roll back the iteration and
re-audit as in 3d, and record why. A new `medium`/`low` issue in the same aspect is
acceptable when the aspect score still rose; mention it in the report. Otherwise record the
iteration as **fixed** with the score delta.

Give the user a one-line progress update per iteration, e.g.
`Iteration 2/5: fixed <aspectId> issue in src/api/client.ts (high) — score 74 → 77`.

## 4. Stop conditions

Stop at the first that holds:

- the overall score is at or above `target`;
- `max` iterations have run (every attempted fix counts, kept or reverted; skipped issues do
  not);
- no fixable issue is left (everything remaining was attempted or needs a human decision);
- two consecutive iterations ended reverted — the remaining issues need a closer look.

## 5. Report

Finish with a short summary:

- baseline score → final score and the stop reason;
- a table of iterations: issue id, aspect, severity, file, outcome (fixed / reverted /
  skipped), score after;
- issues that need a human decision and suspected false positives, with ids and reasons;
- the verification commands that ran and their final status;
- the changed files (`git status --short`), and a suggestion to review the diff and commit.
