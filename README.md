# Tech Audit Tool

An AI-powered command-line tool to perform technical audits on frontend web projects. This tool analyzes your project's codebase, configuration, and dependencies to provide a comprehensive health report and actionable recommendations.

## Features

Currently, the tool checks the following aspects:

- **TypeScript Configuration**: Verifies the presence of `tsconfig.json` and ensures strict mode is enabled.
- **ESLint Configuration**: Checks for proper ESLint setup to ensure code quality.
- **Prettier Configuration**: Checks for Prettier configuration to ensure consistent code formatting.
- **Dependencies & Security**: Analyzes `package.json` for outdated packages and known security vulnerabilities (using `npm audit` and `npm outdated`).

## Installation

To use the tool in your project, you can install it globally or run it via `npx` (once published). For now, you can clone this repository and build it locally.

```bash
git clone <repository-url>
cd tech-audit-tool
npm install
npm run build
```

## Usage

You can run the audit tool using the npm script:

```bash
# Run audit on the current directory
npm run audit
```

Alternatively, you can link the package globally to use the `tech-audit` command anywhere:

```bash
# Link the package
npm link

# Run audit in any project
tech-audit .
```

### PR Review Mode

The tool includes a **dedicated interactive PR review command** that provides a tailored experience for reviewing pull requests:

```bash
# Launch the interactive PR review tool
npm run review-pr
```

This command offers:

- 🔍 **Autocomplete branch selection** — lists remote branches with fuzzy search, remembers the last used base branch
- 🎯 **Automatic PR-relevant filtering** — only shows audit aspects that apply to changed files
- 📊 **Report format selection** — choose between Markdown, HTML, or AI Prompt output interactively

#### Review by GitHub PR URL

The simplest way to review a PR is to pass its GitHub URL directly:

```bash
npm run review-pr -- https://github.com/owner/repo/pull/123
```

This will:

1. Parse the URL to determine owner, repo, and PR number
2. Look for a local checkout of the repository (current directory first, then project history in `~/.tech-audit-history.json`)
3. Use the `gh` CLI to resolve the base and head branches, then `git fetch` the latest refs
4. Run the audit locally — **no `GITHUB_TOKEN` needed** for this flow

If no local checkout is found, the tool falls back to cloning the repository (which requires a `GITHUB_TOKEN`).

**Prerequisites for URL mode:** the [`gh` CLI](https://cli.github.com/) must be installed and authenticated (`gh auth login`).

#### Review by Azure DevOps PR URL

You can also review a pull request hosted on Azure DevOps by passing its URL:

```bash
npm run review-pr -- "https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/123"
```

This will:

1. Parse the URL to determine the organization, project, repo, and PR number (URL-encoded spaces such as `Waste%20Vision` are decoded automatically)
2. Look for a local checkout of the repository (current directory first, then project history)
3. Use the `az` CLI (`az repos pr show`) to resolve the base and head branches, then `git fetch` the latest refs
4. Run the audit locally over the changed files

If the `az` CLI cannot resolve the branches, the tool falls back to interactive base-branch selection.

**Prerequisites for Azure DevOps mode:**

- A **local checkout** of the repository is required — cloning from Azure DevOps is not supported.
- The [Azure CLI](https://learn.microsoft.com/cli/azure/) must be installed and authenticated (`az login`), with the DevOps extension installed (`az extension add --name azure-devops`).

> **Note:** Azure DevOps support is **review-only** — results are not posted back to the PR. Posting comments is currently available for GitHub PRs only.

#### Manual branch selection

You can also pass options directly to skip the interactive prompts:

```bash
# Run against a base branch (e.g., main)
npm run review-pr -- --pr-base main

# Optionally specify the head branch (defaults to HEAD)
npm run review-pr -- --pr-base main --pr-head my-feature-branch

# Automatically post the results to a GitHub PR
npm run review-pr -- --pr-base main --pr-number 123 --github-token $GITHUB_TOKEN

# Suppress baselined issues and hide low-confidence findings
npm run review-pr -- --pr-base main --baseline .techauditrc.baseline.json --min-confidence high
```

See [Configuration](#configuration) for the `--baseline` and `--min-confidence` options.

#### Remote PR review (clone-based)

For repos you don't have locally, use `--pr-url` or `--repo` with `--pr-number`. This clones the repository into a temporary directory and requires a `GITHUB_TOKEN`:

```bash
npm run review-pr -- --pr-url https://github.com/owner/repo/pull/123 --github-token $GITHUB_TOKEN
npm run review-pr -- --repo owner/repo --pr-number 123 --github-token $GITHUB_TOKEN
```

Alternatively, you can invoke PR mode via the standard audit command:

```bash
npm run audit -- . --pr-base main
```

_(Note: If you have globally linked the package via `npm link`, you can use `tech-audit` instead of `npm run audit --`)_

### AI Report Review

After running an audit, you can let AI review the report for quality, accuracy, and consistency of findings:

```bash
# Add --review flag to any audit run
npm run audit -- . --review

# Also works with PR review
npm run review-pr -- --pr-base main --review
```

You can also review an existing audit report separately:

```bash
# Launch the standalone review tool
npm run review-report -- path/to/audit-report.md

# Specify AI provider and output path
npm run review-report -- report.md --provider anthropic --output my-review.md
```

The review analyzes each aspect's score, validates issue severity, checks for false positives, and produces a `*-review.md` report with suggested improvements.

## Environment Variables

| Variable            | Description                                          |
| ------------------- | ---------------------------------------------------- |
| `ANTHROPIC_API_KEY` | API key for Anthropic Claude AI provider             |
| `OPENAI_API_KEY`    | API key for OpenAI GPT provider                      |
| `AI_PROVIDER`       | Force AI provider (`anthropic` or `openai`)          |
| `GITHUB_TOKEN`      | GitHub personal access token for posting PR comments |
| `PR_NUMBER`         | Pull request number (for CI/CD automation)           |

## Configuration

You can configure the tool by creating a `.techauditrc.json` file in the root of your project.

### License Checks

Customize allowed and high-risk licenses:

```json
{
  "licenses": {
    "allowed": ["BlueOak-1.0.0", "CC-BY-4.0", "Public Domain"],
    "highRisk": ["GPL-3.0"]
  }
}
```

### Baseline / Suppression

Record all currently-reported issues as a **baseline** so future runs only surface
_new_ findings. This is the recommended way to adopt the tool on an existing codebase
without being blocked by pre-existing debt.

```bash
# Record every current issue and exit; writes .techauditrc.baseline.json
npm run audit -- . --update-baseline

# Subsequent runs automatically suppress baselined issues
npm run audit -- .
```

Configure a custom baseline path (relative paths are resolved per project, which keeps
separate baselines in a monorepo):

```json
{
  "baseline": {
    "path": ".techauditrc.baseline.json"
  }
}
```

The `--baseline <path>` flag overrides the configured path. Scores are **not**
recalculated when issues are suppressed — they reflect overall code quality, not the
count of currently-visible issues.

### Confidence Gate

Each issue can carry a `confidence` of `low`, `medium`, or `high`. The gate can hide
low-confidence findings so the PR gatekeeper fails only on confident ones, reducing
false-positive friction. Issues without an explicit confidence are treated as `medium`.

```json
{
  "gate": {
    "minConfidence": "high"
  }
}
```

The `--min-confidence <level>` flag (available on both `audit` and `review-pr`) overrides
the configured threshold:

```bash
# Only show high-confidence issues
npm run review-pr -- --pr-base main --min-confidence high
```

A threshold of `low` (the default) filters nothing. As with baseline suppression, scores
are not recalculated when issues are hidden.

### Aspect Timeouts

Each aspect runs under a timeout; when it is exceeded the audit stops waiting for that aspect, scores it `0`,
and reports a `critical` "Aspect execution timed out" issue. On large codebases the
ESLint-based aspects (e.g. `strict-eslint`, `sonarjs`, `vue-eslint`) or the AI aspects can
exceed the defaults — raise the limits to give them more room.

| Field               | Applies to                                        | Default         |
| ------------------- | ------------------------------------------------- | --------------- |
| `aspectTimeoutMs`   | Regular (non-AI) aspects                          | `180000` (180s) |
| `aiAspectTimeoutMs` | AI-powered aspects (e.g. `architecture-analysis`) | `300000` (300s) |
| `aspectTimeouts`    | Per-aspect overrides, keyed by aspect id          | —               |

```json
{
  "aspectTimeoutMs": 600000,
  "aiAspectTimeoutMs": 600000,
  "aspectTimeouts": {
    "strict-eslint": 900000,
    "sonarjs": 900000
  }
}
```

Timeouts are resolved in order: a per-aspect `aspectTimeouts` override wins; otherwise AI
aspects use `aiAspectTimeoutMs` and all other aspects use `aspectTimeoutMs`. All values are
in milliseconds and must be positive integers (invalid values are ignored with a warning).

### Issues-only reports

The `--issues-only` flag (available on both `audit` and `review-pr`) strips everything that
is not an issue from the `markdown` and `html` reports: scores, executive summary, roadmap,
before-production checklist, summary table, per-aspect summaries and the files-scanned list.
Only aspects that have issues are shown. This is handy for PR reviews where you just want to
see what needs fixing. It combines with `--level` and `--min-confidence`:

```bash
# Markdown report with only critical/high issues, nothing else
npm run review-pr -- --pr-base main --issues-only --level critical,high

# Interactive HTML report showing only the findings
npm run audit -- --report html --issues-only
```

The `json`, `prompt` and `sarif` formats are unaffected — they are already issue-focused or
machine-readable.

When you run `audit` or `review-pr` interactively (without `--issues-only`) and pick the
Markdown or HTML format, the CLI also asks whether to show only issues, so you can enable it
straight from the menu.

## Development

### Prerequisites

- Node.js (v14 or higher)
- npm

### Setup

1.  Clone the repository.
2.  Install dependencies: `npm install`
3.  Build the project: `npm run build`

### Coding Standards

This project follows **ultra-strict** TypeScript and ESLint standards to ensure maximum code quality and type safety.

📖 **Read the complete coding standards**: [`CODING_STANDARDS.md`](./CODING_STANDARDS.md)

Key highlights:

- ✅ Strict TypeScript with all compiler flags enabled
- ✅ NO `any` types allowed
- ✅ Explicit return types on all functions
- ✅ 200+ ESLint rules enforced
- ✅ Consistent code formatting with Prettier

Before contributing:

```bash
npm run lint        # Check for lint errors
npm run lint:fix    # Auto-fix lint issues
npm run build       # Verify TypeScript compilation
```

### AI Tool Integration

This project includes configuration files for AI coding assistants to ensure generated code follows our strict standards:

- **Cursor IDE**: [`.cursorrules`](./.cursorrules)
- **GitHub Copilot**: [`.github/copilot-instructions.md`](./.github/copilot-instructions.md)
- **Claude/Gemini/ChatGPT**: [`.ai/instructions.md`](./.ai/instructions.md)

All AI tools are configured to reference our coding standards and generate compliant code automatically.

### Git Hooks

This project uses **Husky** and **lint-staged** to enforce coding standards through Git hooks:

**Pre-commit Hook** (runs on staged files):

- ✅ TypeScript type checking
- ✅ Prettier formatting check
- ✅ ESLint validation

**Pre-push Hook** (runs on all files):

- ✅ Complete TypeScript type checking
- ✅ Full Prettier formatting check
- ✅ Complete ESLint validation

Hooks are automatically installed when running `npm install`. All checks must pass before commits and pushes are allowed.

To run checks manually:

```bash
npm run type-check     # TypeScript type checking
npm run format:check   # Prettier formatting check
npm run lint           # ESLint validation
npm run lint:fix       # Auto-fix ESLint issues
```

### Running Tests

```bash
# Run all tests
npm test

# Run tests in watch mode
npx vitest

# Run tests with coverage
npx vitest run --coverage
```

### Output Formats

The audit tool supports three output formats:

- **Markdown** (`.md`) — structured report with scores, summaries, and detailed issues per aspect
- **HTML** — interactive report with visual charts and score badges, auto-opens in browser
- **AI Prompt** (`.prompt.md`) — condensed format optimized for AI review and follow-up analysis

Reports are saved to `audit-reports/<project-name>/` with timestamps.

## Roadmap

- [x] AI Integration for architectural and naming analysis
- [x] Automated report generation (Markdown/HTML)
- [x] CI/CD integration (GitHub Actions)
- [x] PR Review Mode
- [x] AI Report Review
- [ ] Support for more frameworks (React, Vue, Angular specific checks)
- [ ] GitFlow analysis
- [ ] Plugin system for custom aspects

## License

ISC
