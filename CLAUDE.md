# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project Overview

Tech Audit Tool is a TypeScript CLI that performs comprehensive code quality audits on frontend web projects. It features AI-powered analysis (Anthropic Claude / OpenAI), multiple output formats, and a dedicated PR review mode.

## Commands

```bash
npm run build          # Compile TS → dist/ (CommonJS), copies configs and docker files
npm run dev            # Run CLI via tsx (no build needed)
npm run lint           # ESLint check on src/
npm run lint:fix       # Auto-fix ESLint issues
npm run format         # Prettier auto-format
npm run format:check   # Prettier check only
npm run type-check     # TypeScript type-check without emit
npm run test           # Vitest with coverage (vitest run --coverage); fails below the coverage floor in vitest.config.ts
npm run audit          # Run compiled audit CLI
npm run review-pr      # Run compiled PR review CLI
npm run dev:review-pr  # PR review via tsx
npm run review-report  # Run compiled report review CLI
npm run dev:review-report # Report review via tsx
npm run docs:api       # typedoc API reference of the public entry point (src/index.ts) into docs/public/api; fails on warnings
npm run docs:build     # Generate per-aspect docs pages + API reference and build the VitePress site in docs/ (run `npm --prefix docs install` once)
npm run eval           # Build + per-aspect precision/recall on eval/fixtures; non-zero exit on regression vs eval/baseline.json
```

Run a single test file: `npx vitest run src/utils/fileFilters.test.ts`

Tests use Vitest with globals enabled — `describe`, `it`, `expect` are available without imports. Test files are co-located: `foo.ts` → `foo.test.ts`.

## Git Hooks

Pre-commit: runs `npm run type-check` then `npx lint-staged` (Prettier + ESLint on staged `*.ts` only)
Pre-push (all files): format:check + type-check + eslint

## Architecture

**CLI entry points** (`src/bin/`):

- `cli.ts` — main audit command (Commander.js), supports `--review` flag for AI report review
- `reviewPr.ts` — interactive PR review with branch autocomplete, supports `--review` flag
- `reviewReport.ts` — standalone AI review of existing audit reports
- `shared.ts` — thin re-export barrel over `src/cli/` (kept so existing imports keep working)

**CLI modules** (`src/cli/`): the shared CLI logic, one concern per module — `options` (CLI options, non-interactive mode, output paths), `aiSetup`, `aspectSelection`, `monorepo`, `auditProject` (per-project orchestration), `reporting`, `outputs` (badge, scorecard, benchmark, webhooks), `gating`, `remediation`, `commitStatus`, `falsePositiveMarks`, `pullRequestPreview`, and one posting module per platform (`githubPullRequest`, `gitlabMergeRequest`, `bitbucketPullRequest`, `azureDevOpsPullRequest`). `review-pr` is platform-agnostic: each platform implements `PullRequestPlatform` (`pullRequestPlatform.ts`) in its own module (`githubPlatform`, `azureDevOpsPlatform`, `gitlabPlatform`, `bitbucketPlatform`), registered in `pullRequestPlatforms.ts`; `pullRequestSource` (local checkout → interactive fallback → clone) and `pullRequestPosting` (posting platform, report format) hold the shared flow, so a new platform is one module plus a registry entry. New CLI logic goes into the matching module, not into `src/bin/shared.ts`.

**Core engine** (`src/core/`):

- `AuditRunner` orchestrates aspect execution
- `AuditContext` / `FileSystemAuditContext` provides file system access, git integration, command execution
- `ReportGenerator` produces Markdown reports
- `ReportReviewer` AI-powered review of audit results (validates scores, checks issue accuracy)
- `ConfigLoader` reads `.techauditrc.json`

**Audit flow**: CLI entry → project discovery (monorepo support) → `FileSystemAuditContext` creation → `AuditRunner.run()` executes selected aspects → report generation (Markdown/HTML/GitHub PR comment)

**Aspects** (`src/aspects/`): 30+ audit checks organized by category (architecture, eslint, process, quality, security, typescript). Each implements `AuditAspect` interface with `async run(context: AuditContext): Promise<AspectResult>`. Aspects return a 0-100 score, summary, details, and issues array.

**Aspect registry** (`src/config/aspects.ts`): Maps aspect IDs to metadata including `isPrRelevant` flag for PR mode filtering. `src/config/aspectRegistry.consistency.test.ts` fails when a registered aspect is missing from the README list, lacks a co-located test, or the README intro count ("ships N audit aspects") is out of date.

**AI prompts** (`src/prompts/`): one module per AI aspect holding its prompts; `promptVersions.ts` records each aspect's prompt version and a fingerprint of its module plus the shared prompt sources (`utils/promptContext.ts`, `core/aiProjectContext.ts`), and `promptVersions.consistency.test.ts` fails when one of them changes without updating it. A prompt text change raises the version and puts the `npm run eval -- --ai` delta in the PR.

**Services** (`src/services/`): `AiService` interface with `AnthropicService` and `OpenAiService` implementations. AI is optional — aspects degrade gracefully when unavailable.

**Evaluation** (`src/eval/`, `src/bin/eval.ts`): runs aspects on the annotated fixtures in `eval/fixtures/<scenario>/` (`expected.json` + `project/`, plus `base/` for a PR-mode scenario, keyed `<aspect>@pr`) and compares per-aspect precision/recall with `eval/baseline.json`. Fixtures without annotations are clean projects (false-positive rate). `src/eval/evalCoverage.consistency.test.ts` fails when a PR-relevant aspect the eval can run has no fixture. Fixture code is deliberately flawed and excluded from Prettier/ESLint/self-audit. `npm run eval -- --ai` compares AI aspects with `eval/baseline.ai.json`, per prompt version and answering model.

**Reporters** (`src/reporters/`): `GithubPrReporter` (posts to PR), `HtmlReporter`, `PromptReporter`, `ReviewReporter` (AI review output).

**Public API** (`src/index.ts`): the only stable surface; `runAudit` (`src/api/runAudit.ts`) is the library facade. Everything not exported there is internal. Types referenced by exported symbols must be exported too, or `npm run docs:api` fails.

**Types** (`src/types/index.ts`): Core interfaces — `AuditAspect`, `AuditContext`, `AspectResult`, `AuditResult`, `AuditIssue`. Uses branded types (`AspectId`, `RuleId`, `ProjectId`).

## Releases

release-please (`.github/workflows/release-please.yml`, `release-please-config.json`) derives versions and `CHANGELOG.md` from Conventional Commit PR titles. Don't bump versions or edit changelogs by hand. The CLI version lives in `src/version.ts` (`toolVersion`, kept in sync with `package.json`); never hard-code a version string elsewhere.

## Coding Standards

This project enforces ultra-strict TypeScript and ESLint rules. Full reference: `CODING_STANDARDS.md`.

**TypeScript**: All strict flags + `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noPropertyAccessFromIndexSignature`. Target ES2023, build output is CommonJS.

**Critical rules**:

- `Array<T>` syntax, never `T[]`
- `ReadonlyArray<T>` for parameters/return types when not mutated; `readonly` on interface properties
- Explicit return types on all functions
- Explicit accessibility modifiers on all class members
- Inline type imports: `import { type MyType } from './module'`
- No `any` — use proper types or `unknown` with type guards
- No default exports (only named exports)
- No abbreviations (`error` not `err`, `index` not `idx`)
- Boolean naming: prefix with `is`, `has`, `can`, `should`, `will`, `did`, `are`
- Unused variables: prefix with `_`

**Import organization** (4 groups, alphabetically sorted, blank lines between):

1. Built-in & External packages
2. Internal project imports
3. Relative imports (parent & sibling)
4. Index, Object, Type

**Style** (Prettier): single quotes, semicolons, trailing commas, 100 char line width, 2 space indent.

**File naming**: camelCase or PascalCase (enforced by `unicorn/filename-case`).

## Verification Before Committing

```bash
npm run lint       # Zero errors required
npm run build      # Must compile
npm run test       # Tests must pass
```
