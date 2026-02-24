# Audit Tool: Pull Request Reviews Support Plan

## Goal Description

The current tech-audit-tool analyzes entire projects. The goal is to extend it to support reviewing Pull Requests (PRs). This involves analyzing only the changed files in a PR, adjusting the AI prompts to act as a PR reviewer, optimizing linters to only scan changed files, and providing a way to report the findings directly back to a GitHub PR.

## Proposed Changes

### 1. CLI Input & Options

Add new CLI flags to `src/bin/cli.ts` to enable PR mode and gather necessary information.

- `--pr-base <branch>`: The base branch to compare against (e.g., `main`).
- `--pr-head <branch>`: The head branch (optional, defaults to `HEAD`).
- `--github-token <token>`: Required for posting comments on GitHub PRs.
- `--pr-number <number>`: The PR number (can often be auto-detected in CI).
- If `--pr-base` is provided (or if running in a CI environment where `GITHUB_BASE_REF` is present), the tool enters **PR Mode**.

### 2. Context Extension (`src/core/AuditContext.ts` & `src/types/index.ts`)

Extend the `AuditContext` to provide information about the changed files.

- Add properties/methods to `AuditContext`:
  - `isPrMode: boolean`
  - `getChangedFiles(): Promise<string[]>`: Returns a list of files that changed between `pr-base` and `pr-head` using `git diff --name-only`.
  - `getDiff(filePath?: string): Promise<string>`: Returns the `git diff` for the project or a specific file.
- Update `FileSystemAuditContext` in `src/core/AuditContext.ts` to implement these new methods by executing `git diff` commands via Node's `child_process`.

### 3. Aspect Adaptations

Modify existing Aspects to behave differently when `context.isPrMode` is true.

#### AI Aspects (e.g., `NamingAnalysisAspect.ts`, `ArchitectureAspect.ts`)

- Instead of sampling arbitrary source files, fetch the files returned by `context.getChangedFiles()`.
- Provide the AI with the actual `git diff` of those files so it can see exactly what was added/removed, making the review highly contextual.
- Adjust the AI prompt: "You are reviewing a Pull Request. Focus on the changed lines..."

#### Linter/Tool Aspects (e.g., `EslintAspect.ts`, `StrictEslintAspect.ts`)

- If in PR mode, run the linter only on the files returned by `context.getChangedFiles()`.
  - E.g., change `npx eslint .` to `npx eslint file1.ts file2.ts`.
- Filter the resulting issues to only report violations that occur on the _changed or added lines_ (parsing the unified diff to cross-reference line numbers).

#### Project-wide Aspects (e.g., `NpmAuditAspect.ts`, `DependenciesAspect.ts`)

- Check if `package.json` or `package-lock.json` are in the changed files.
- If they are not, skip the aspect and return a perfect score (100) with a summary like "Skipped: No dependency changes in this PR."

### 4. GitHub PR Reporter (`src/reporters/GithubPrReporter.ts`)

Create a new reporter designed specifically for CI/CD pipelines.

- Uses the GitHub REST API (via `fetch` or `octokit`).
- Takes the generated Markdown report.
- Posts it as a comment on the specified PR (`--pr-number`).
- Alternatively, it could post inline review comments for specific files and line numbers if an issue contains `filePath` and `line`.

## Verification Plan

### Automated Tests

- Create unit tests for `FileSystemAuditContext` simulating git diff outputs.
- Create tests for modified Aspects (like `NamingAnalysisAspect`) mocking `isPrMode = true` and verifying it requests diffs instead of full file contents.

### Manual Verification

- Run the tool on a local branch with uncommitted or locally committed changes using `--pr-base main`.
- Verify that the ESLint aspect only reports errors in the modified files.
- Verify that the AI aspects only review the modified code and their summaries mention the PR context.
- (Optional) Create a test PR on GitHub, run the tool via a GitHub Action, and verify it successfully posts a comment on the PR.

## TODO List

- [x] **Phase 1: CLI and Context Foundations**
  - [x] Add CLI flags (`--pr-base`, `--pr-head`, `--github-token`, `--pr-number`) in `src/bin/cli.ts`.
  - [x] Add `isPrMode`, `getChangedFiles()`, `getDiff()` to `AuditContext` interface (`src/types/index.ts`).
  - [x] Implement `isPrMode`, `getChangedFiles()`, and `getDiff()` in `FileSystemAuditContext` (`src/core/AuditContext.ts`).
  - [x] Write unit tests for the new `FileSystemAuditContext` functionality.
- [x] **Phase 2: Linter Aspect Adaptations**
  - [x] Modify `EslintAspect.ts` to run specifically on `context.getChangedFiles()` when `isPrMode` is true.
  - [x] Implement filtering in ESLint to only report issues mapping to modified lines in the diff.
  - [x] Adapt `StrictEslintAspect.ts` similarly.
- [x] **Phase 3: AI and Project Aspect Adaptations**
  - [x] Modify `NamingAnalysisAspect.ts` to use `context.getChangedFiles()` and inject `context.getDiff()` into prompts.
  - [x] Apply the same contextual PR changes to `ArchitectureAspect.ts` and `SecurityAspect.ts`.
  - [x] Update project-wide aspects (`NpmAuditAspect.ts`, `DependenciesAspect.ts`, `LicenseAspect.ts`) to early-return 100 if their relevant configuration files (`package.json`, `package-lock.json`, etc.) are not in `getChangedFiles()`.
- [x] **Phase 4: GitHub Integration**
  - [x] Create `GithubPrReporter.ts` in `src/reporters`.
  - [x] Implement posting results as a comment to GitHub PRs via the API.
  - [x] Update `src/bin/cli.ts` to output via `GithubPrReporter` if PR flags are provided.
- [x] **Phase 5: Final Review & Testing**
  - [x] Perform end-to-end tests on a local PR scenario.
  - [x] Update documentation (`README.md`) on how to use PR mode.
