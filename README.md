# Tech Audit Tool

[![Self-audit score](https://github.com/ThijsTyZ/tech-audit-tool/raw/badges/badge.svg)](#self-audit-dogfooding)

An AI-powered command-line tool to perform technical audits on frontend web projects. This tool analyzes your project's codebase, configuration, and dependencies to provide a comprehensive health report and actionable recommendations.

📖 **Documentation site:** [thijstyz.github.io/tech-audit-tool](https://thijstyz.github.io/tech-audit-tool/) — a page per audit aspect plus guides for CI integration, configuration, AI providers and policy-as-code.

## Audit Aspects

The tool currently ships 97 audit aspects, organized by category. The canonical registry lives in `src/config/aspects.ts`; aspect ids (in backticks) are used for selection and per-aspect configuration such as `aspectTimeouts`.

### TypeScript

- **TypeScript Configuration** (`typescript`) — Checks tsconfig.json strictness and compiler options
- **TypeScript Overrides** (`typescript-overrides`) — Detects tsconfig overrides that weaken strict settings
- **TypeScript Casting** (`typescript-casting`) — Finds type assertions (as X) and non-null assertions (!)
- **TypeScript Types** (`typescript-types`) — Analyzes type coverage and any/unknown usage
- **Primitive Obsession Analysis** (`primitive-obsession`) — Detects primitive types used where branded types fit
- **ReadonlyArray Spread Detection** (`readonly-array-spread`) — Finds ReadonlyArray-to-mutable-Array conversions

### Code Quality

- **Error Handling Patterns** (`error-handling`) — Checks try/catch usage, error typing, and propagation
- **Variable Declaration** (`variable-declaration`) — Checks const/let usage and immutability patterns
- **Code Complete Analysis** (`code-complete`) — Checks for TODOs, stubs, and incomplete implementations
- **Prettier Configuration** (`prettier`) — Checks Prettier setup and formatting consistency
- **Code Complexity** (`complexity`) — Cyclomatic complexity, nesting depth, function size
- **Commented Code** (`commented-code`) — Finds commented-out code blocks in source files
- **TODO Comments** (`todo-comments`) — Finds TODO, FIXME, and HACK comments in code
- **AI Readiness** (`ai-readiness`) — Comprehensive check of AI coding assistant configuration, content quality, safety, and project AI-friendliness
- **Circular Dependency Check** (`circular-dependency`) — Detects circular import chains between modules
- **Code Duplication Check** (`duplication`) — Finds duplicate code blocks across source files (jscpd, over every directory that holds JavaScript/TypeScript sources)
- **Cross-file Consistency** (`consistency`) — Checks naming and pattern consistency across files
- **DRY Analysis** (`dry-analysis`) — Detects repeated logic that could be abstracted
- **Dead Code Detection** (`dead-code`) — Finds unused exports, functions, and variables
- **Test Adequacy (PR)** (`test-adequacy`) — Checks if PR changes have adequate test coverage
- **Test Quality** (`test-quality`) — Detects test smells: skipped/focused tests, missing or trivial assertions, snapshot-only tests, oversized snapshots, and flakiness signals (real timers, real clock, randomness, real network, shared mutable state)
- **Mutation Testing (Stryker)** (`mutation-testing`) — Runs Stryker mutation testing via Docker (Jest/Vitest projects) and scores how many mutants the test suite kills, surfacing surviving-mutant hotspots; full-audit only, gracefully skips when no supported test runner is detected
- **Performance Anti-Patterns** (`performance-anti-patterns`) — Detects N+1 queries, memory leaks, slow patterns
- **ORM Anti-Patterns** (`orm-anti-patterns`) — Flags N+1 queries and lazy relation access inside loops, and full-entity fetches without field scoping (Prisma/TypeORM/Sequelize)
- **Feature-Flag Hygiene** (`feature-flag-hygiene`) — Flags stale flags hardcoded to always-on/off, flags with no cleanup/expiry metadata, and mismatches between flags referenced in code and flags defined in the flag config
- **Locale Pitfalls** (`locale-pitfalls`) — Flags hardcoded date/number/currency formatting that should use Intl instead (currency concatenation, toFixed for money, manual date assembly, hardcoded date format strings, regex thousands separators)
- **i18n Readiness** (`i18n-readiness`) — Flags hardcoded user-facing strings not routed through i18n, translation keys used in code but missing from locale files (and vice versa), and key inconsistencies across locale files
- **Risk Hotspot Map** (`risk-hotspot-map`) — Ranks files that are both frequently changed (git churn) and highly complex, pinpointing where bugs are likely to cluster
- **Structured Logging Quality** (`structured-logging-quality`) — Flags console.\* left in production code, unstructured logging where a structured logger is available, PII in log calls, and server handlers logging without a correlation/request ID
- **CSS / Styling Quality** (`css-styling-quality`) — Flags `!important` overuse, inline styles instead of classes/tokens, likely-dead CSS selectors, and raw z-index magic values (sprawl)
- **Component API Design Quality** (`component-api-design-quality`) — Flags components with too many props, boolean-prop explosion (suggest a variant/union prop instead), and props drilled unchanged through several intermediate components
- **Async/Await Anti-Patterns** (`async-patterns`) — Detects common async/await mistakes like await-in-loop, unnecessary async, mixed styles
- **Bundle Size Analysis** (`bundle-size`) — Identifies large dependencies, missing tree-shaking support, and known heavy packages
- **Bundle Budget Enforcement** (`bundle-budget`) — Enforces per-route/chunk size budgets against the build output and fails on size regressions versus a recorded baseline
- **Accessibility (a11y)** (`accessibility`) — Detects missing alt attributes, clickable non-interactive elements, and other a11y issues
- **Deep Accessibility (axe-core)** (`axe-accessibility`) — Runs real axe-core WCAG rule evaluation (Docker) against markup extracted from `.html` files, Vue `<template>` blocks, and JSX/TSX return trees, reporting violations with rule IDs and severities
- **SEO & Web Metadata** (`seo-metadata`) — Checks page title, meta description, `<html lang>`, canonical URL, Open Graph and Twitter tags (HTML entry points and Next.js/Nuxt metadata APIs), robots.txt and sitemap
- **Image / Asset Optimization** (`image-optimization`) — Flags large raster image assets, `<img>` tags without a loading attribute, and projects that offer no modern image formats (WebP/AVIF)
- **Resource Efficiency** (`resource-efficiency`) — Green-software checks for patterns that cost money and energy: `setInterval` network polling and `refetchInterval`/`refreshInterval`/`pollInterval`/`pollingInterval` options below 5 s, `useEffect` without a dependency array that fetches after every render, client components that fetch while rendering, Express/Fastify/Koa servers without a compression middleware (unless nginx, Caddy or the host compresses), nginx/Caddy configs without gzip/Brotli, TTF/OTF/EOT fonts without a WOFF2 version and static text assets over 500 KB without a precompressed `.br`/`.gz`
- **Magic Values Detection** (`magic-values`) — Finds magic numbers and repeated string literals
- **Scalability Analysis** (`scalability`) — Checks caching strategy, AI API optimization, background job processing
- **Render Performance** (`render-performance`) — Detects React re-render risks from inline objects, functions, and arrays
- **Next.js Patterns** (`nextjs-patterns`) — Flags Next.js pitfalls: misplaced "use client" directives, client components that export metadata, are async, import server-only modules or read server environment variables (the last two also in the modules a client component imports), `<img>` instead of `next/image`, server fetch calls without a caching strategy and dynamic routes without generateMetadata
- **Angular Patterns** (`angular-patterns`) — Flags Angular pitfalls: `subscribe()` calls a component or directive never ends (no `takeUntilDestroyed`/`takeUntil`/`take`, not kept for unsubscribing), large components on the default change detection strategy, component methods called in template bindings and `*ngFor` without `trackBy`
- **Svelte Patterns** (`svelte-patterns`) — Flags Svelte pitfalls: `$:` reactive statements without a reactive dependency (dependencies hidden in called functions, or reassigning their own input), Svelte 5 `$effect` blocks that only assign state (use `$derived`), store `subscribe()` calls that are never unsubscribed, and `on:click`/`onclick` handlers on non-interactive elements without a keyboard handler, on `<a>` without `href`, plus `autofocus`
- **Resilience & Error Recovery** (`resilience`) — Checks error boundaries, monitoring, and loading/error states
- **Documentation** (`documentation`) — Documentation quality analysis (AI-enhanced when available)
- **Onboarding Readiness** (`onboarding-readiness`) — Scores how easily a new contributor can get productive across five factors: JSDoc/TSDoc coverage of the public API, Architecture Decision Records, setup/run instructions (AI-judged when available), test runnability, and knowledge distribution (git-derived bus factor and single-owner areas)
- **Naming Conventions (AI)** (`naming-analysis`) — AI-powered analysis of naming patterns and consistency

### ESLint

- **ESLint Configuration** (`eslint`) — Checks ESLint setup and rule configuration
- **ESLint Overrides** (`eslint-overrides`) — Detects eslint-disable comments in source files
- **Strict ESLint Audit** (`strict-eslint`) — Runs strict ESLint rules via Docker
- **SonarJS Analysis** (`sonarjs`) — Bug detection and cognitive complexity (Docker)
- **Vue ESLint Analysis** (`vue-eslint`) — Vue-specific linting rules via Docker
- **React ESLint Analysis** (`react-eslint`) — React-specific linting rules via Docker
- **Lodash ESLint Analysis** (`lodash-eslint`) — Detects inefficient Lodash usage patterns via Docker

### Architecture

- **Dependencies** (`dependencies`) — Analyzes dependency health, updates, and bloat
- **Dependency Freshness (libyear)** (`dependency-freshness`) — Measures libyear and major versions behind per direct dependency from npm registry release dates; scored on total libyears (see [Dependency Freshness](#dependency-freshness))
- **Dependency Hygiene** (`dependency-hygiene`) — Detects unused dependencies (depcheck) and duplicate resolved package versions
- **Architecture Boundaries** (`architecture-boundaries`) — Checks module boundaries and import restrictions
- **Architecture Analysis (AI)** (`architecture-analysis`) — AI-powered architecture and design review
- **Concern Separation** (`concern-separation`) — Detects API calls in components, global state, mixed state management
- **SQL / Migration Quality** (`sql-migration-quality`) — Flags destructive migrations without a rollback path, foreign keys missing an index, `SELECT *` queries, and multi-statement writes without a transaction
- **Custom Rules** (`custom-rules`) — Checks the declarative rules in the `customRules` config: forbidden imports, forbidden patterns, required files and file-length limits
- **API Contract Validation** (`api-contract-validation`) — Validates OpenAPI/Swagger and GraphQL schema contracts, cross-checks them against implemented routes/resolvers, and flags breaking schema changes in PR mode

### Process

- **Git Hooks** (`git-hooks`) — Checks for pre-commit and pre-push hook setup
- **Test Coverage** (`test-coverage`) — Evaluates test file presence and coverage setup
- **CI/CD Pipeline** (`pipeline`) — Checks for CI/CD configuration and automation
- **PR Title & Description (AI)** (`pr-description`) — Checks if the PR title and description are descriptive and match the changes
- **Generated File Edit Detection** (`generated-file-edits`) — Flags manual edits to generated files and tracked build output
- **Gate Configuration Changes** (`gate-config-changes`) — Flags PRs that change `.techauditrc.json`, the baseline, the false-positive file or local plugins, so changes to the quality gate are reviewed explicitly
- **PR Size & Complexity** (`pr-size`) — Assesses the size/complexity of PR changes, weighted per file type
- **PR & Branch Hygiene** (`branch-hygiene`) — Flags PRs that span unrelated domains, mix refactoring with new functionality, or lack a linked issue/tracking reference
- **Commit Message Quality** (`commit-message-quality`) — Checks commits for Conventional Commits format and non-descriptive messages; judges meaningfulness against the diff with AI when available

### Security

- **Code Security Patterns** (`code-security`) — Detects XSS, injection, and insecure patterns
- **Secrets & Security** (`secrets`) — Scans for hardcoded API keys and credentials, including secrets committed and later removed from recent git history
- **Prompt Injection Canary** (`prompt-injection`) — Flags text that tries to instruct an AI reviewer (PR description, commits, changed lines, docs); see [Prompt-Injection Hardening](#prompt-injection-hardening)
- **Hardcoded URLs** (`hardcoded-urls`) — Finds hardcoded URLs that should be configurable
- **NPM Security Audit** (`npm-audit`) — Runs npm audit for known vulnerabilities
- **Lockfile Integrity & Dependency Pinning** (`lockfile-integrity`) — Verifies lockfile presence/sync and flags loose version ranges
- **GitHub Actions Security** (`actions-security`) — Flags GitHub Actions supply-chain and injection risks: actions not pinned to a commit SHA, privileged workflows that check out pull request code, broad token permissions, script injection and leaked secrets
- **Security Headers & CSP** (`security-headers`) — Checks the security headers configured in next.config, vercel.json, netlify.toml, _headers, nginx and helmet: missing CSP, HSTS, X-Frame-Options or Referrer-Policy, and weak CSP (unsafe-inline, unsafe-eval, wildcard sources)
- **License Compliance Check** (`license-check`) — Checks dependency licenses for compliance risks
- **Software Bill of Materials (CycloneDX)** (`sbom`) — Generates a CycloneDX SBOM of every lockfile-resolved dependency and reports components without a declared license
- **Transitive Vulnerability & Supply-Chain Depth** (`transitive-vulnerability-depth`) — Flags unusually deep/wide transitive dependency chains, single-maintainer or stale dependencies, and dependency names that closely resemble a well-known package (typosquat heuristic)
- **Authentication & Authorization Security** (`auth-security`) — Checks JWT handling, CORS, rate limiting, and security headers
- **Input Validation** (`input-validation`) — Detects unvalidated request input and missing validation libraries

### Privacy

- **Privacy & Data Protection Patterns** (`privacy-patterns`) — Detects PII in logs, sensitive data storage, tracking consent issues
- **Data Flow Analysis** (`data-flow`) — Analyzes data flow patterns, tenant scoping, and deletion endpoints
- **Compliance & Legal** (`compliance`) — Checks privacy policy, cookie consent, tracking inventory, audit logging

### DevOps

- **Infrastructure & Deployment** (`infrastructure`) — Checks Dockerfile quality, health endpoints, monitoring, environment config
- **Container & IaC Quality** (`container-iac-quality`) — Checks Dockerfiles (unpinned base images, secrets in ENV/ARG, root final stage, missing HEALTHCHECK or .dockerignore), Kubernetes workloads (missing resource limits, privileged containers, unpinned images) and Terraform (hardcoded secrets, security groups open to the internet)
- **Error Monitoring Integration** (`error-monitoring`) — Checks for an error monitoring SDK, its initialization and error boundary wiring
- **Web Vitals / RUM Instrumentation** (`web-vitals`) — Checks for web-vitals or RUM instrumentation and that collected metrics are reported to an endpoint or analytics
- **Cost & Operational Risk** (`cost-risk`) — Detects paid APIs, vendor lock-in, missing usage limits

### Vibe Check

- **AI Code Patterns (Vibe Check)** (`ai-code-patterns`) — Detects hallucinated imports, placeholders, fake auth, low test ratio
- **AI Code Quality (Vibe Check)** (`ai-code-quality`) — Detects prompt injection, unsanitized AI output, copy-paste patterns

## Installation

To use the tool in your project, you can install it globally or run it via `npx` (once published). For now, you can clone this repository and build it locally.

```bash
git clone <repository-url>
cd tech-audit-tool
npm install
npm run build
```

A few aspects (marked "via Docker" above) run their tooling in a Docker container. Without
Docker — not installed, or the daemon is not running — those aspects are skipped with a warning
instead of failing the audit: the report (and, for the inline PR comment formats, a summary
comment on the pull request) lists them under "Skipped Aspects" with the reason, and
they are left out of the overall score. Only when every selected aspect needs Docker does the
audit stop with an error.

Tools run without `npx`, so an audit never downloads a package at run time. Tools tech-audit ships
with (jscpd for `duplication`) run from its own installation. Tools whose version belongs to the
audited project — its TypeScript compiler (`typescript`) and its ESLint (`eslint`) — are taken
from the project's `node_modules` (or a parent's, for hoisted workspaces); when the project has not
installed them, the aspect is listed under "Skipped Aspects" with the reason. Aspects write
nothing into the audited project, apart from the files `sbom` and `bundle-budget` are configured
to produce: jscpd's report and the `.tsbuildinfo` of an incremental `tsc --noEmit` go to an OS
temp directory. `duplication` only counts clones in files the audit includes, so `.gitignore`d
and excluded files do not lower its score. A run in which every aspect was skipped or failed has
no score: it is not held against `--fail-under` (also not by `--set-commit-status`, which reports
"No score" instead of 0) and leaves the badge, score history and baseline untouched.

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

### Quick Setup (`tech-audit init`)

`tech-audit init` sets up a project in about a minute. It detects the project setup, suggests an
audit profile and writes the files needed to gate pull requests:

```bash
tech-audit init                  # interactive: confirm profile, CI gate, CI platform and hook
tech-audit init --yes            # accept the detected defaults without prompting
tech-audit init --yes --profile production --ci-platform gitlab --fail-under 70 --no-hook
```

- **`.techauditrc.json`**: `{ "profile": "<profile>" }`. The profile is suggested from the
  project: tests, CI and TypeScript → `production`; tests or CI → `startup`; otherwise
  `prototype`. `enterprise` is opt-in only. The config is loaded back through the config loader,
  so an unparsable file fails immediately.
- **CI configuration** that audits every pull/merge request and fails below the gate (default: the
  profile's overall threshold). The platform is detected from existing CI files and defaults to
  GitHub:

  | `--ci-platform` | File                               | Runs                                    |
  | --------------- | ---------------------------------- | --------------------------------------- |
  | `github`        | `.github/workflows/tech-audit.yml` | the [GitHub Action](#github-action)     |
  | `gitlab`        | `.gitlab-ci.yml`                   | `npx tech-audit --ci` on merge requests |
  | `bitbucket`     | `bitbucket-pipelines.yml`          | `npx tech-audit --ci` on pull requests  |
  | `azure`         | `azure-pipelines.yml`              | `npx tech-audit --ci` on pull requests  |
  | `none`          | —                                  | —                                       |

  The CI file goes in the repository root, where the platform discovers it. For a project in a
  subdirectory (`tech-audit init packages/web`) the GitLab, Bitbucket and Azure jobs audit that path;
  the GitHub Action audits the whole repository, so run `init` from the root for GitHub. Those jobs
  first install dependencies with the package manager of your lockfile (`npm ci`, or `yarn`/`pnpm`
  via corepack), so the license and vulnerability checks have `node_modules` to inspect.

  The GitLab job sets `DISABLED_ASPECTS` to the Docker-based aspects, because Docker-in-Docker
  cannot bind-mount the job's checkout; the Bitbucket step enables the `docker` service instead.
  Azure Repos ignores the YAML `pr` trigger, so `init` reminds you to add a build validation
  branch policy that runs the pipeline.

- **Pre-commit hook**: installs [`tech-audit-precommit`](#pre-commit-fast-mode) (Husky-aware; the
  hooks directory is resolved through git, so worktrees and `core.hooksPath` work).
  This is the default inside a git repository; skip it with `--no-hook`.

Existing files are never overwritten unless you pass `--force`. A skipped file is reported, so you
can merge the generated settings by hand. AI keys are optional: each generated config notes where
to add `ANTHROPIC_API_KEY` as a CI secret.

### AI Providers

AI-powered aspects (and PR/report review) work with Anthropic Claude, OpenAI GPT, xAI Grok,
Google Gemini, Azure OpenAI, any OpenAI-compatible API (OpenRouter, Mistral, Groq, LM Studio, …),
or a local [Ollama](https://ollama.com) server — AI is entirely optional and every aspect degrades
gracefully when no provider is available.

```bash
# Anthropic (default when ANTHROPIC_API_KEY is set)
npm run audit -- . --anthropic-key $ANTHROPIC_API_KEY

# OpenAI
npm run audit -- . --openai-key $OPENAI_API_KEY --provider openai

# xAI Grok
npm run audit -- . --grok-key $XAI_API_KEY --provider grok

# Google Gemini
npm run audit -- . --gemini-key $GEMINI_API_KEY --provider gemini

# OpenAI-compatible (OpenRouter, Mistral, Groq, LiteLLM, LM Studio, …)
export OPENAI_COMPATIBLE_BASE_URL=https://openrouter.ai/api/v1
export OPENAI_COMPATIBLE_MODEL=openai/gpt-5 # required for non-OpenRouter endpoints
npm run audit -- . --openai-compatible-key $OPENAI_COMPATIBLE_API_KEY --provider openai-compatible

# Local server without auth (e.g. LM Studio): no key needed
OPENAI_COMPATIBLE_BASE_URL=http://localhost:1234/v1 OPENAI_COMPATIBLE_MODEL=<model-id> \
  npm run audit -- . --provider openai-compatible

# Azure OpenAI — deployment name is the model id passed to the API
export AZURE_OPENAI_ENDPOINT=https://my-resource.openai.azure.com
export AZURE_OPENAI_DEPLOYMENT=gpt-4o
npm run audit -- . --azure-openai-key $AZURE_OPENAI_API_KEY --provider azure-openai

# Local Ollama (no API key needed) — start it first with `ollama serve`
npm run audit -- . --provider ollama
```

With no `--provider` flag and no cloud API key configured, the tool automatically checks for a
local Ollama server on `http://localhost:11434` and uses it if one responds. Set `OLLAMA_HOST` to
point at a non-default address, and `OLLAMA_MODEL` to pick a model (e.g. `codellama`, `mistral`) —
otherwise you'll be prompted to pick from the models you have installed locally.

#### Azure OpenAI notes

- Set `AZURE_OPENAI_ENDPOINT` to your resource root (`https://{resource}.openai.azure.com`) or the full `…/openai/v1` URL.
- Set `AZURE_OPENAI_DEPLOYMENT` to the **deployment name** in Azure AI Foundry — that name is sent as the `model` field to the API.
- Use `--provider azure-openai` when you also have other cloud keys configured, so CI does not auto-select Anthropic/OpenAI first.

### Non-interactive / CI Mode

For CI/CD pipelines, skip every interactive prompt with `--ci` (alias `--non-interactive`):

```bash
tech-audit --ci --all-aspects --report json --fail-under 70 .
```

- `--ci` / `--non-interactive` — skips project directory, report format, aspect selection, AI provider/model, and level-filter prompts, using defaults for anything not passed as a flag
- `--all-aspects` — runs every available aspect without prompting for a selection (useful outside `--ci` too)
- `--fail-under <score>` — exits with code `1` when the overall score is below the given threshold, so the pipeline step fails
- `ENABLED_ASPECTS` (env var) and `LEVEL_FILTER` (env var) still take precedence over `--all-aspects`/defaults if set — see [Environment Variables](#environment-variables)

**Example GitHub Actions step:**

```yaml
- run: npx tech-audit --ci --all-aspects --report json --fail-under 70 .
  env:
    ANTHROPIC_API_KEY: ${{ secrets.ANTHROPIC_API_KEY }}
```

**Example GitLab CI job:**

```yaml
audit:
  script:
    - npx tech-audit --ci --all-aspects --report json --fail-under 70 .
  variables:
    ANTHROPIC_API_KEY: $ANTHROPIC_API_KEY
```

_(`review-pr` has equivalent `--non-interactive` and `--fail-under` support for PR-mode CI runs — see [PR Review Mode](#pr-review-mode).)_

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

#### Gate configuration in PR reviews

A PR is gated with the configuration it started from, not with its own: `.techauditrc.json`
(with relative `extends` policies), the baseline and the false-positive file are read from the
merge-base of base and head (`git show <merge-base>:<path>`). A PR that raises `gate.budget`,
adds `ignore` globs or baselines its own issues is still gated by the base, and the
`gate-config-changes` aspect flags the change so reviewers see it. False-positive marks made on
the PR itself are applied to the run as well.

- `--config-from-head` — gate with the PR's own configuration instead (trusted setups only).
- `--allow-plugins` — load the plugins listed in the base configuration. Without it a PR review
  loads no plugins, because plugin code comes from the checkout under review and runs with the
  reviewer's tokens.

The [trust model](https://thijstyz.github.io/tech-audit-tool/guide/trust-model) lists every
input and where it is read from.

#### Review by Azure DevOps PR URL

You can review a pull request hosted on Azure DevOps by passing its URL:

```bash
npm run review-pr -- "https://dev.azure.com/<org>/<project>/_git/<repo>/pullrequest/123"
```

This will:

1. Parse the URL to determine the organization, project, repo, and PR number (URL-encoded spaces such as `My%20Project` are decoded automatically)
2. Look for a local checkout of the repository (current directory first, then project history in `~/.tech-audit-history.json`)
3. Use the Azure DevOps REST API (or `az repos pr show`) to resolve base/head branches and PR metadata, then `git fetch` the latest refs
4. If no local checkout is found, automatically clone the repository into a temporary directory using your Azure token
5. Run the audit over the changed files
6. Optionally post inline comment threads, summary threads, and commit/PR status checks back to Azure DevOps!

**Prerequisites for Azure DevOps mode:**

- Provide an Azure DevOps token via `--azure-token`, `AZURE_DEVOPS_TOKEN`, `AZURE_DEVOPS_EXT_PAT`, or `SYSTEM_ACCESSTOKEN` (in Azure Pipelines), OR have the [Azure CLI](https://learn.microsoft.com/cli/azure/) authenticated (`az login`).

#### Review by GitLab MR URL

You can review a merge request hosted on GitLab (gitlab.com or self-managed) by passing its URL:

```bash
npm run review-pr -- "https://gitlab.com/<namespace>/<project>/-/merge_requests/123"
```

This will:

1. Parse the URL to determine the host, project path (including nested subgroups), and MR IID
2. Look for a local checkout of the repository (current directory first, then project history in `~/.tech-audit-history.json`)
3. Use the GitLab REST API (or `glab mr view`) to resolve base/head branches and MR metadata, then `git fetch` the latest refs
4. If no local checkout is found, automatically clone the repository into a temporary directory using your GitLab token
5. Run the audit over the changed files
6. Optionally post inline discussion threads, summary discussions, and commit/pipeline status checks back to GitLab!

**Prerequisites for GitLab mode:**

- Provide a GitLab token via `--gitlab-token`, `GITLAB_TOKEN`, or `CI_JOB_TOKEN` (automatically available in GitLab CI).

#### Review by Bitbucket PR URL

You can review a pull request hosted on Bitbucket Cloud by passing its URL:

```bash
npm run review-pr -- "https://bitbucket.org/<workspace>/<repo>/pull-requests/123"
```

This will:

1. Parse the URL to determine the workspace, repo slug, and PR ID
2. Look for a local checkout of the repository (current directory first, then project history in `~/.tech-audit-history.json`)
3. Use the Bitbucket Cloud REST API 2.0 to resolve base/head branches and PR metadata, then `git fetch` the latest refs (Bitbucket has no equivalent of `gh`/`glab`/`az`, so there is no CLI fallback — API access requires credentials)
4. If no local checkout is found, automatically clone the repository into a temporary directory using your Bitbucket credentials
5. Run the audit over the changed files
6. Optionally post inline comments, summary comments, and build status checks back to Bitbucket!

**Prerequisites for Bitbucket mode:**

- Provide Bitbucket credentials via `--bitbucket-token`/`BITBUCKET_TOKEN` (a repository or workspace access token, sent as a Bearer token), OR `BITBUCKET_EMAIL` + `BITBUCKET_API_TOKEN` (Basic auth using an [Atlassian account API token](https://support.atlassian.com/atlassian-account/docs/manage-api-tokens-for-your-atlassian-account/) — Bitbucket Cloud app passwords were retired on 2026-06-09).

#### Manual branch selection

You can also pass options directly to skip the interactive prompts:

```bash
# Run against a base branch (e.g., main)
npm run review-pr -- --pr-base main

# Optionally specify the head branch (defaults to HEAD)
npm run review-pr -- --pr-base main --pr-head my-feature-branch

# Automatically post the results to a GitHub PR
npm run review-pr -- --pr-base main --pr-number 123 --github-token $GITHUB_TOKEN

# Automatically post the results to an Azure DevOps PR
npm run review-pr -- --pr-base main --pr-number 123 --azure-token $AZURE_DEVOPS_TOKEN

# Automatically post the results to a GitLab MR
npm run review-pr -- --pr-base main --pr-number 123 --gitlab-token $GITLAB_TOKEN

# Automatically post the results to a Bitbucket PR
npm run review-pr -- --pr-base main --pr-number 123 --bitbucket-token $BITBUCKET_TOKEN

# Suppress baselined issues and hide low-confidence findings
npm run review-pr -- --pr-base main --baseline .techauditrc.baseline.json --min-confidence high

# Post a real commit status check (GitHub, Azure DevOps, GitLab, or Bitbucket), write a score badge,
# and render a shareable SVG scorecard (score, grade, streak, achievements)
npm run review-pr -- --pr-url https://github.com/owner/repo/pull/123 --github-token $GITHUB_TOKEN \
  --set-commit-status --badge-output tech-audit-badge.json --scorecard-output tech-audit-scorecard.svg

npm run review-pr -- --pr-url "https://dev.azure.com/org/project/_git/repo/pullrequest/123" \
  --azure-token $AZURE_DEVOPS_TOKEN --set-commit-status --badge-output tech-audit-badge.json

npm run review-pr -- --pr-url "https://gitlab.com/group/project/-/merge_requests/123" \
  --gitlab-token $GITLAB_TOKEN --set-commit-status --badge-output tech-audit-badge.json

npm run review-pr -- --pr-url "https://bitbucket.org/workspace/repo/pull-requests/123" \
  --bitbucket-token $BITBUCKET_TOKEN --set-commit-status --badge-output tech-audit-badge.json
```

See [Configuration](#configuration) for the `--baseline` and `--min-confidence` options.

#### PR review scope & diff-aware filtering

By default, PR reviews focus **strictly on the lines changed in the PR** (`diffAware: suppress`). Pre-existing issues on untouched lines in modified files (or unrelated parts of the repository) are automatically hidden to prevent alert fatigue.

"What the PR changed" is computed against the **merge-base** of the base and the head (like `git diff base...head`), not against the tip of the base branch: commits that landed on the base after the PR branched off are not attributed to the PR. The report header states the commit that was used (`**Diff base:** <sha> (merge-base of origin/main and HEAD)`). When no merge-base can be found — a shallow checkout, or unrelated histories — the review falls back to the tip of the base and the report shows a warning; fetch the full history to fix that (for example `fetch-depth: 0` in `actions/checkout`).

You can customize this scoping behavior using flags or config:

```bash
# PR changes only (default in review-pr): only report findings on lines added/modified in the PR
npm run review-pr -- --pr-base main --only-changed-lines

# Include pre-existing issues in touched files (with demoted severity)
npm run review-pr -- --pr-base main --diff-aware demote

# Full project audit (disable diff filtering)
npm run review-pr -- --pr-base main --diff-aware off

# Include comments for outside-diff issues when posting to GitHub / Azure DevOps / GitLab / Bitbucket PRs
npm run review-pr -- --pr-base main --include-outside-diff
```

#### Remote PR review (clone-based)

For repos you don't have locally, use `--pr-url` or `--repo` with `--pr-number`. This clones the repository into a temporary directory. The clone starts shallow and is deepened step by step until the merge-base of the PR is available, so all commits of the PR are reviewed without downloading the full history of a large repository:

```bash
# GitHub remote PR review
npm run review-pr -- --pr-url https://github.com/owner/repo/pull/123 --github-token $GITHUB_TOKEN
npm run review-pr -- --repo owner/repo --pr-number 123 --github-token $GITHUB_TOKEN

# Azure DevOps remote PR review
npm run review-pr -- --pr-url "https://dev.azure.com/org/project/_git/repo/pullrequest/123" --azure-token $AZURE_DEVOPS_TOKEN

# GitLab remote MR review
npm run review-pr -- --pr-url "https://gitlab.com/group/project/-/merge_requests/123" --gitlab-token $GITLAB_TOKEN

# Bitbucket remote PR review
npm run review-pr -- --pr-url "https://bitbucket.org/workspace/repo/pull-requests/123" --bitbucket-token $BITBUCKET_TOKEN
```

A remote review handles the PR as code you do not trust yet:

- `--install-deps` installs the clone's dependencies **without lifecycle scripts**
  (`--ignore-scripts`; for pnpm also `--ignore-pnpmfile`; for Yarn 3+ `--mode=skip-build` and
  for Yarn 2 `--skip-builds`, which also skip workspace builds; Yarn always runs with `YARN_IGNORE_PATH=1`, so a release
  committed to the repository does not run). The flags follow the Yarn version that actually
  runs; when it cannot be determined, nothing is installed. `--allow-install-scripts` runs the
  scripts, for PRs you trust.
- For a PR from a fork, the aspects that run the project's own tools on your machine (ESLint
  with the project's configuration, the TypeScript compiler, `npm-audit` through a yarn release
  the repository pins, `dependency-hygiene` through the JavaScript configuration depcheck loads)
  are skipped and listed as skipped in the report. `--allow-fork-tooling`
  runs them anyway. Docker-based aspects still run, in their container.
- Every command that runs in the audited project, in any mode, gets an allowlisted environment
  (`PATH`, `HOME`, `CI`, locale, proxy and package-manager settings) instead of yours, so AI
  keys, platform tokens and webhook URLs stay in tech-audit's own process. Variables whose name
  contains `token`, `auth`, `secret`, `password` or `key` are never passed, nor values that are
  URLs with credentials (`http://user:password@proxy:8080`). For a private
  registry whose `.npmrc` reads `${NPM_TOKEN}`, list it in `TECH_AUDIT_PASS_ENV=NPM_TOKEN`
  (comma-separated) — only for code you trust.

Alternatively, you can invoke PR mode via the standard audit command:

```bash
npm run audit -- . --pr-base main
```

_(Note: If you have globally linked the package via `npm link`, you can use `tech-audit` instead of `npm run audit --`)_

#### GitHub Action

Run PR review as a GitHub Action, with a real commit status check and a score badge, without hand-writing a workflow that invokes the CLI:

```yaml
name: Tech Audit
on:
  pull_request:

jobs:
  audit:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      statuses: write
      pull-requests: write
    steps:
      - uses: actions/checkout@v4
      - uses: ThijsTyZ/tech-audit-tool@v2.2.0 # x-release-please-version
        with:
          pr-url: ${{ github.event.pull_request.html_url }}
          fail-under: '70'
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          badge-output: 'tech-audit-badge.json'
```

Pin the action to a release tag or commit SHA: the action builds and runs the code at that ref
(cached between runs), so results stay reproducible and an update only arrives when you change the
pin. The `version` output reports the tech-audit version that ran.

Use the `pull_request` trigger. Do **not** combine `pull_request_target` with a checkout of
the PR head (`ref: ${{ github.event.pull_request.head.sha }}`): that runs the PR's code with the
base repository's secrets and a write token, which is exactly what a malicious fork PR needs.

Inputs (all optional except none — everything has a sensible default):

| Input                        | Description                                                                                                | Default                    |
| ---------------------------- | ---------------------------------------------------------------------------------------------------------- | -------------------------- |
| `pr-url`                     | Full PR URL to review                                                                                      | auto-detected              |
| `fail-under`                 | Fail the job (and the commit status) below this score                                                      | unset (never fails)        |
| `github-token`               | Token for API calls, commit status, and PR comments                                                        | `${{ github.token }}`      |
| `anthropic-api-key`          | Enables AI-powered aspects (Anthropic)                                                                     | unset (AI aspects skipped) |
| `openai-api-key`             | Enables AI-powered aspects (OpenAI), used instead of Anthropic when set                                    | unset                      |
| `xai-api-key`                | Enables AI-powered aspects (xAI Grok)                                                                      | unset                      |
| `gemini-api-key`             | Enables AI-powered aspects (Google Gemini)                                                                 | unset                      |
| `openai-compatible-api-key`  | API key for an OpenAI-compatible endpoint (optional for unauthenticated local servers)                     | unset                      |
| `openai-compatible-base-url` | Base URL for OpenAI-compatible API (enables the provider)                                                  | unset                      |
| `openai-compatible-model`    | Model id for the compatible endpoint (required unless the endpoint is OpenRouter)                          | unset                      |
| `azure-openai-api-key`       | Azure OpenAI API key                                                                                       | unset                      |
| `azure-openai-endpoint`      | Azure OpenAI resource URL (e.g. `https://my-resource.openai.azure.com`)                                    | unset                      |
| `azure-openai-deployment`    | Azure deployment name (defaults to `gpt-4o`)                                                               | unset                      |
| `provider`                   | Force AI provider (`anthropic`, `openai`, `grok`, `gemini`, `azure-openai`, `openai-compatible`, `ollama`) | unset (auto-detect keys)   |
| `report`                     | Report format (`markdown`, `html`, `json`, `sarif`, `pdf`, `github-inline-all`, `github-inline-select`)    | `markdown`                 |
| `set-commit-status`          | Post a real commit status check for the audit result                                                       | `true`                     |
| `badge-output`               | Path to write a shields.io endpoint JSON badge                                                             | unset (skipped)            |
| `scorecard-output`           | Path to write a shareable SVG scorecard (score, grade, streak, achievements)                               | unset (skipped)            |
| `slack-webhook`              | Slack incoming webhook URL to post an audit summary to                                                     | unset (skipped)            |
| `teams-webhook`              | Microsoft Teams incoming webhook URL to post an audit summary to                                           | unset (skipped)            |
| `extra-args`                 | Additional raw CLI arguments                                                                               | unset                      |

**Setting up a required status check:** the action posts a commit status under the `tech-audit` context (via `--set-commit-status`). In the repo's branch protection settings (Settings → Branches → your branch ruleset), add `tech-audit` to "Require status checks to pass before merging" so PRs below the `fail-under` threshold cannot be merged.

**Score badge:** point a [shields.io endpoint badge](https://shields.io/badges/endpoint-badge) at the `badge-output` JSON once it's published somewhere public (e.g. committed to a `gh-pages` branch, or uploaded as a release asset):

```markdown
![Tech Audit Score](https://img.shields.io/endpoint?url=https://raw.githubusercontent.com/<owner>/<repo>/<branch>/tech-audit-badge.json)
```

For a private repository, where shields.io cannot fetch the JSON, pass `--badge-svg-output tech-audit-badge.svg` (CLI) instead. It writes a self-contained SVG badge with the same label, score and colors, which you can commit to a branch and embed via `https://github.com/<owner>/<repo>/raw/<branch>/tech-audit-badge.svg`. GitHub serves it to anyone who can read the repository.

**Shareable scorecard:** `--scorecard-output tech-audit-scorecard.svg` writes a self-contained SVG card showing the overall score and letter grade, the score-improvement streak, the delta versus the previous audit, and up to four unlocked achievements (e.g. _Personal Best_, _Hot Streak_, _All Clear_). Streaks and achievements are derived from the score history recorded by earlier (non-PR) audits in the same reports directory. Embed the published SVG in a PR description or team channel, or attach it to a release:

```markdown
![Tech Audit Scorecard](https://raw.githubusercontent.com/<owner>/<repo>/<branch>/tech-audit-scorecard.svg)
```

### Peer Benchmarking

Turn a raw score into context: _"your security score is in the 40th percentile of similar projects."_ Benchmarking is **opt-in** and runs only on full (non-PR) audits:

```bash
BENCHMARK_URL=https://benchmark.example.com BENCHMARK_SALT=<org-secret> \
  npm run audit -- . --non-interactive --all-aspects --benchmark
```

The report then gets a **📊 Peer Benchmark** section with the overall percentile and a per-aspect table (lowest percentile first: where peers do better). The percentiles are also included in `--report json`. A benchmark failure only logs a warning; it never fails the audit.

**What is sent — and what is not.** Each submission contains only:

| Field          | Example                                            |
| -------------- | -------------------------------------------------- |
| `projectId`    | salted SHA-256 hash (64 hex chars)                 |
| `cohort`       | `{ "framework": "react", "sizeBucket": "medium" }` |
| `aspectScores` | `{ "security": 81, "eslint": 64, … }`              |

No code, file paths, issue text, project or repository names are ever sent. The project id is a hash of the normalized `origin` remote (plus the sub-project path in monorepos) mixed with `BENCHMARK_SALT`; set the salt to an org-wide secret so the server operator can't confirm a guessed repository. Aspects that failed to run are left out so tooling failures don't skew peers.

**Overall percentile.** The audit's own overall score is not sent: it depends on which aspects you selected and on your configured weights, so it isn't comparable across projects. Instead the server takes the unweighted mean of the aspects you ran and compares it with the same mean for peers that ran all of those aspects. If fewer than 5 such peers exist, the report shows only per-aspect percentiles.

**Cohorts & k-anonymity.** Projects are grouped by framework (`next`, `nuxt`, `react`, `vue`, `angular`, `node`, `other`) and size (`small` < 100 files, `medium` < 1000, `large`). Percentiles are only reported once a cohort has at least 5 distinct projects; below that the server falls back to all projects, and below 5 in total it reports nothing yet. The same applies per aspect. Each project keeps one entry (its latest run), so re-running an audit can't skew the cohort.

**Self-hosting the server.** The aggregation server has no dependencies beyond Node and ships with this package:

```bash
# From a checkout
npm run build && BENCHMARK_SUBMIT_TOKEN=<token> BENCHMARK_DATA_FILE=./benchmark.json npm run benchmark-server

# Or with Docker
docker build -f docker/Dockerfile.benchmarkServer -t tech-audit-benchmark .
docker run -p 8787:8787 -v benchmark-data:/data -e BENCHMARK_SUBMIT_TOKEN=<token> tech-audit-benchmark
```

| Server variable                    | Description                                                                              | Default        |
| ---------------------------------- | ---------------------------------------------------------------------------------------- | -------------- |
| `PORT`                             | Listen port                                                                              | `8787`         |
| `BENCHMARK_DATA_FILE`              | JSON file the submissions are persisted to                                               | in-memory only |
| `BENCHMARK_SUBMIT_TOKEN`           | Required `Authorization: Bearer <token>` (clients set `BENCHMARK_TOKEN`)                 | —              |
| `BENCHMARK_ALLOW_OPEN_SUBMISSIONS` | `true` to run without a token. Anyone who can reach the server can then add or skew data | `false`        |
| `BENCHMARK_MAX_PROJECTS`           | Hard cap on stored projects; new projects get `503` once reached (updates still work)    | `100000`       |
| `BENCHMARK_RETENTION_DAYS`         | Drop projects that haven't submitted in this many days (enforced on start and hourly)    | `365`          |

The server refuses to start without a token unless open submissions are explicitly enabled.

Endpoints: `POST /v1/submissions` (stores a submission and returns its percentiles) and `GET /health`. Run it behind a TLS-terminating reverse proxy, and add per-client rate limiting there if the endpoint is reachable beyond your organization.

### Notifications & PDF Report

Post an audit summary (overall score + top issues) to a Slack or Microsoft Teams channel via an incoming webhook, and/or generate a management-friendly PDF report alongside the usual Markdown/HTML/JSON output:

```bash
# Post to Slack and/or Teams (also works with review-pr and the GitHub Action)
tech-audit --ci --all-aspects --fail-under 70 --slack-webhook $SLACK_WEBHOOK_URL .
tech-audit --ci --all-aspects --fail-under 70 --teams-webhook $TEAMS_WEBHOOK_URL .

# Generate a PDF report instead of Markdown/HTML
tech-audit --report pdf .
```

Webhook URLs can also be set via the `SLACK_WEBHOOK_URL` / `TEAMS_WEBHOOK_URL` environment variables instead of flags. Notifications fire whenever a webhook is configured, regardless of the chosen `--report` format, so you can e.g. write an HTML report to disk while also pinging a Slack channel.

### Pre-commit Fast Mode

Catch issues on staged changes before they even reach CI, with a lightweight local audit that runs as a git pre-commit hook:

```bash
# Install into .husky/pre-commit (or .git/hooks/pre-commit if Husky isn't used)
npx tech-audit-precommit --install

# Run it manually against whatever is currently staged
npx tech-audit-precommit
```

By default it runs only the subset of PR-relevant aspects that need no Docker, local tooling, AI, network access, or build output — keeping it fast enough for every commit. It scopes analysis to the staged file set only, the same way `--pr-base`/`--pr-head` scope a PR review to changed files.

```bash
# Block the commit when a staged-file issue is at or above this severity
npx tech-audit-precommit --fail-on high

# Block the commit when the overall score is below this value
npx tech-audit-precommit --fail-under 70

# Run every PR-relevant aspect instead of the fast subset (slower; may need Docker/AI/network)
npx tech-audit-precommit --all-pr-aspects
```

Without `--fail-on`/`--fail-under`, the hook is informational only — it prints findings but never blocks the commit.

### VS Code Extension (live diagnostics)

Shift the gatekeeper left one more step: the extension in [`extension/`](extension/) runs the same fast aspect subset in the editor and surfaces findings as native diagnostics (squiggles + Problems panel) while you work.

```bash
npm run build              # build the engine first — the extension consumes dist/
npm run extension:compile  # installs the extension's deps, compiles extension/src -> extension/out
```

Then press `F5` in VS Code with `extension/` open to launch an Extension Development Host. To build a distributable VSIX, run `npm --prefix extension run package` — it packs the engine into a tarball and installs it into the extension, because the `file:..` dependency used during development cannot be resolved from an installed VSIX.

| Setting                     | Default | Description                                  |
| --------------------------- | ------- | -------------------------------------------- |
| `techAudit.enable`          | `true`  | Master switch for editor diagnostics         |
| `techAudit.runOnSave`       | `true`  | Re-analyze a file on every save              |
| `techAudit.runOnOpen`       | `false` | Also analyze a file when it is opened        |
| `techAudit.minimumSeverity` | `low`   | Hide findings below this severity            |
| `techAudit.aspects`         | `[]`    | Aspect ids to run instead of the fast subset |
| `techAudit.aspectTimeoutMs` | `15000` | Per-aspect timeout for editor runs           |

Commands: **Tech Audit: Analyze Active File**, **Analyze All Open Files**, **Clear Diagnostics**. Severities map to `critical`/`high` → Error, `medium` → Warning, `low` → Information, `info` → Hint.

The extension talks to the engine through the package's programmatic API rather than shelling out to the CLI:

```ts
import { runLiveDiagnostics } from 'tech-audit-tool';

const { diagnostics } = await runLiveDiagnostics({
  projectRoot: '/path/to/project',
  filePaths: ['src/app.ts'],
  minimumSeverity: 'low',
});
```

`runLiveDiagnostics` runs the fast, non-AI aspects over the given files and returns only the findings that belong to those files, so project-level aspects never spill noise into an unrelated editor tab.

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

### Programmatic API (`runAudit`)

Run an audit from your own Node.js code. `runAudit` returns the `AuditResult` (overall score,
per-aspect results and issues) without writing reports, posting to a PR or setting
`process.exitCode`:

```js
const { runAudit } = require('tech-audit-tool');

const result = await runAudit({ projectPath: '.', aspectIds: ['typescript', 'secrets'] });
if (result.overallScore < 70) process.exitCode = 1;
```

Options: `aspectIds` (default: every aspect relevant to the project, except Docker-based),
`aiService` (e.g. `new AnthropicService(key)`), `config` (overrides `.techauditrc.json`),
`pullRequestBase`/`pullRequestHead`, `shouldUseCache` (default `false`) and
`shouldApplySuppressions` (baseline, false positives and confidence gate; default `true`).
[`examples/runAudit.cjs`](examples/runAudit.cjs) is a runnable script.

Only what `src/index.ts` exports is public API under semantic versioning; other modules in
`dist/` are internal. The typedoc reference is generated with `npm run docs:api` and published
with the [documentation site](#documentation-site).

### Codebase Query (natural language)

Ask structural questions about a codebase in plain English. The tool first builds a deterministic
index from the shared project graph and the AST — per module: exports, internal imports and
dependents, package imports, unused exports, React components, custom hooks, and every API call
(`fetch`, `axios`, `ky`, `got`, `useQuery`, `useSWR`, …) with whether its failure is handled
within its enclosing function (`try/catch`, `.catch()`, a rejection handler, or reading a hook's
`error`/`isError`) — plus
circular dependencies. The AI answers from that index and the source of the most relevant files, and
cites files and lines; references to files that don't exist in the index are dropped.

```bash
# One-off question (any AI provider; see "AI Providers")
npx tech-audit-query "Which components call APIs without error handling?"

# Query another project and get machine-readable output
npx tech-audit-query --project ../my-app --json "What depends on src/lib/http.ts?"

# Interactive session: the index is built once, then ask as many questions as you like
npx tech-audit-query

# From a checkout
npm run dev:query -- "Which exports are unused?" --output answers.md
```

| Flag                        | Description                                                                        |
| --------------------------- | ---------------------------------------------------------------------------------- |
| `--project <dir>`           | Project to query (defaults to the current directory)                               |
| `--json`                    | Print the answer as JSON (question, answer, references, confidence)                |
| `--output <file>`           | Also append each answer to a file                                                  |
| `--provider`, key           | Same AI provider options as the other commands                                     |
| `--embeddings`              | Also rank files by local Ollama embeddings (default with `--provider ollama`)      |
| `--no-embeddings`           | Keyword ranking only, also with the Ollama provider                                |
| `--embedding-model <model>` | Ollama embedding model (default `OLLAMA_EMBEDDING_MODEL`, else `nomic-embed-text`) |

`.techauditrc.json` `ignore` patterns and `.gitignore` are respected; test files are excluded
from the index.

**Fully local (offline) queries.** With `--provider ollama`, nothing leaves the machine: the
answer comes from the local model, and the files sent to it are found with local embeddings as
well as by keywords and structural facts, so a question that shares no words with file or symbol
names ("Where do we charge customers?") still finds the right module.

```bash
ollama pull llama3 && ollama pull nomic-embed-text
npx tech-audit-query --provider ollama "Where do we charge customers?"
```

Each module is embedded from its structural facts and the start of its source. The vectors are
stored in `.techaudit-embeddings.json` next to the result cache (`cache.path`), with a hash per
module, so a later run only embeds new and changed files and drops deleted ones; switching the
embedding model rebuilds the store. Add the file to `.gitignore`. If the embedding model is not
available, the query warns and falls back to keyword ranking. `--embeddings` also works with a
cloud provider: then only the answer is generated in the cloud.

### MCP Server (AI coding agents)

`tech-audit-mcp` speaks the [Model Context Protocol](https://modelcontextprotocol.io) over stdio,
so AI coding agents (Claude Code, Cursor, …) can run audits, inspect issues and fix them
themselves. It exposes five tools:

| Tool             | What it does                                                                                                                                                                               |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `run_audit`      | Audit a project (`projectPath`, `aspectIds`, `pullRequestBase`/`pullRequestHead`); scores + counts                                                                                         |
| `list_issues`    | Issues of the latest audit, most severe first; filter by `severity` (minimum), `aspectId`, `filePath`                                                                                      |
| `explain_issue`  | Details, recommendation and the code around one issue (by the `id` from `list_issues`)                                                                                                     |
| `query_codebase` | Natural-language question about the codebase (see [Codebase Query](#codebase-query-natural-language)); needs AI. The index is rebuilt after `run_audit` or with `shouldRefreshIndex: true` |
| `suggest_fix`    | A concrete code fix for one issue; needs AI                                                                                                                                                |

Paths default to the directory the server was started in. `run_audit` reuses the
[result cache](#result-caching) by default (`shouldUseCache: false` turns it off), so repeated
audits after small edits are fast. The AI provider is picked from the environment as for the
other commands (`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `AI_PROVIDER`, a local Ollama, …); without
one, audits run their static analysis only.

```bash
# Claude Code: register the server for the current project
claude mcp add tech-audit -e ANTHROPIC_API_KEY=sk-ant-... -- npx -y -p tech-audit-tool tech-audit-mcp

# From a checkout
npm run build && claude mcp add tech-audit -- node /path/to/tech-audit-tool/dist/bin/mcpServer.js
```

Other MCP clients (Cursor `.cursor/mcp.json`, Claude Desktop `claude_desktop_config.json`, …):

```json
{
  "mcpServers": {
    "tech-audit": {
      "command": "npx",
      "args": ["-y", "-p", "tech-audit-tool", "tech-audit-mcp"],
      "env": { "ANTHROPIC_API_KEY": "sk-ant-..." }
    }
  }
}
```

#### Claude Code skill: audit-and-fix loop

[`skills/audit-fix-loop/SKILL.md`](skills/audit-fix-loop/SKILL.md) is a ready-made
[Claude Code skill](https://docs.claude.com/en/docs/claude-code/skills) on top of the MCP
server. It audits the project, fixes the highest-value issue (severity first, then the
weakest aspect), runs the project's own lint/type-check/test/build, re-audits to confirm the
issue is gone and the score did not drop, and repeats until a score target or an iteration
limit is reached. Fixes that break verification or lower the score are reverted; issues that
need a human decision (secrets in git history, major upgrades, suspected false positives) are
reported instead of fixed. It never commits.

Install it next to the MCP server registration, per project or for all your projects:

```bash
# Per project (commit it to share with your team)
mkdir -p .claude/skills/audit-fix-loop
curl -fsSL -o .claude/skills/audit-fix-loop/SKILL.md \
  https://raw.githubusercontent.com/ThijsTyZ/tech-audit-tool/main/skills/audit-fix-loop/SKILL.md

# Personal: all projects
cp -r /path/to/tech-audit-tool/skills/audit-fix-loop ~/.claude/skills/
```

The skill also ships in the npm package (`node_modules/tech-audit-tool/skills/`). Run it in
Claude Code with optional `key=value` arguments:

```text
/audit-fix-loop                                  # target 90, at most 5 fixes
/audit-fix-loop target=80 max=10
/audit-fix-loop aspects=typescript,secrets       # only these aspects
/audit-fix-loop base=main                        # only the changes against main
```

### Stakeholder Summary

The `--explain-score` flag (available on both `audit` and `review-pr`) lets AI write a concise,
non-technical explanation of the audit result for managers and product owners. It explains why
the project scored the way it did, the key risks in business terms, and recommended actions in
order of priority. The summary is saved as a `*-summary.md` file alongside the report:

```bash
npm run audit -- . --explain-score
```

Without the flag, interactive runs ask whether to generate the summary after the report is written.

### Fix Suggestions & Auto-applied Fixes

The `--suggest-fixes` flag lets AI generate concrete before/after code for the issues found and
writes them to a `*-fixes.md` file next to the report.

Two further flags move from suggestion to remediation:

```bash
# Apply the high-confidence fixes straight to the working tree
npm run audit -- . --apply-fixes

# Apply the fixes and open a GitHub pull request with them
npm run audit -- . --fix-pr
```

`--apply-fixes` implies `--suggest-fixes`, and `--fix-pr` implies `--apply-fixes`. Only _safe_
changes are applied automatically: a suggestion is applied only when its original snippet appears
**exactly once** in the target file. Ambiguous matches, no-ops, missing snippets and whole-file
rewrites are reported as skipped and left for a human to apply from the `*-fixes.md` report.

`--fix-pr` creates a `tech-audit/fixes-<timestamp>` branch off the current branch, commits only the
files it changed, pushes it, and runs `gh pr create` (requires the `gh` CLI to be installed and
authenticated). If the push or PR creation fails, the local commit is kept and a warning is printed.

#### Remediation guardrails

Both flags run through the **remediation orchestrator**, which gates the AI's suggestions before
anything touches disk, verifies the result, and only then opens a pull request:

1. **Scope & confidence gating** — a suggestion is eligible only when the issue is at least
   `medium` severity and `medium` confidence, the file is not on the deny list (lockfiles, build
   output, `.env*`, `.github/workflows/**`, `**/migrations/**`, snapshots, …), and the change stays
   within the per-fix line budget. The most severe issues are picked first, until the fix and file
   budgets are spent.
2. **Safe application** — the surviving fixes go through the same exact-match applier as before.
3. **Verification** — the project's `lint`, `type-check` and `test` npm scripts (whichever exist)
   must pass. If any command fails, **every applied fix is rolled back** and no pull request is
   opened.
4. **Pull request with status linkage** — the PR body records the audit run and score, each applied
   fix with its issue and explanation, the verification commands that passed, the guardrails in
   force, and everything that was deliberately left for a human. In PR mode
   (`--pr-number`), the body links back to the audited pull request and a comment pointing at the
   fix PR is posted on it.

Everything that was not applied stays in the `*-fixes.md` report, so a human can still act on it.

Flags (each overrides the config file):

```bash
npm run audit -- . --fix-pr \
  --fix-min-severity high \      # lowest severity a fix may address (default: medium)
  --fix-min-confidence high \    # lowest confidence a fix may address (default: medium)
  --fix-max-fixes 10 \           # max fixes in one run (default: 20)
  --fix-max-files 5 \            # max files touched in one run (default: 10)
  --fix-max-lines 30 \           # max lines a single fix may replace (default: 40)
  --fix-verify "npm run lint,npm test"   # commands that must pass (default: detected scripts)

# Apply without verifying (not recommended)
npm run audit -- . --apply-fixes --no-fix-verify
```

Or configure the defaults in `.techauditrc.json`:

```json
{
  "remediation": {
    "minSeverity": "high",
    "minConfidence": "high",
    "maxFixes": 10,
    "maxFiles": 5,
    "maxChangedLinesPerFix": 30,
    "excludePaths": ["src/generated/**"],
    "verifyCommands": ["npm run lint", "npm test"],
    "isVerificationEnabled": true
  }
}
```

`excludePaths` only ever adds to the protection: configured patterns are matched separately from
the built-in deny list, so a negated pattern (`!package-lock.json`) cannot unignore a built-in
protected path. Setting `verifyCommands` to `[]` disables verification explicitly; omitting the
key lets the tool detect the project's own scripts.

### Type-Safety Trend

When both `typescript-types` and `typescript-casting` run on every file, each non-PR audit records
three counts in the score history (`.techaudit-history.json` in the reports directory):

- `any` usages: `: any` annotations plus `as any` casts;
- type assertions: `as X` and `as unknown as X`;
- non-null assertions: `value!`.

From the second audit on, the console, the Markdown report (**Score Trend → Type Safety**) and
the HTML report show each count next to the previous audit's, and flag any count that went up.
Counts from a sampled run on a large repository are not recorded, because a sample is not
comparable between audits.

In PR mode, the report gets a **Type Safety Change** section: the net change the diff makes to
the same counts (added minus removed lines in TypeScript sources). If the change adds `any`, casts
or non-null assertions, the section flags it as a type-safety regression.

### Tech Debt in Time / Money

Outside PR mode, every audit also estimates the **remediation effort** implied by the open
issues, expressed in both hours and money. Each issue is costed by a fixed hours-per-severity
heuristic (critical 8h, high 4h, medium 2h, low 0.5h, info 0h by default) times an hourly rate.
The figure is printed to the console, added to the Markdown/HTML report as a **Tech Debt**
section, and recorded in the score history so the report can show whether debt grew or was paid
down since the last audit.

```bash
# Override the rate and currency for this run
npm run audit -- . --hourly-rate 120 --debt-currency USD
```

Or configure it in `.techauditrc.json`:

```json
{
  "techDebt": {
    "hourlyRate": 95,
    "currency": "GBP",
    "hoursBySeverity": { "critical": 12, "high": 6 }
  }
}
```

## Environment Variables

| Variable                     | Description                                                                                                               |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `ANTHROPIC_API_KEY`          | API key for Anthropic Claude AI provider                                                                                  |
| `ANTHROPIC_MODEL`            | Claude model to use (default `claude-sonnet-5-5`); see [AI Model Selection](#ai-model-selection)                          |
| `OPENAI_API_KEY`             | API key for OpenAI GPT provider                                                                                           |
| `OPENAI_MODEL`               | OpenAI model to use (default `gpt-5`)                                                                                     |
| `XAI_API_KEY`                | API key for xAI Grok provider                                                                                             |
| `XAI_MODEL`                  | Grok model to use (e.g. `grok-4.7`, `grok-4.6`)                                                                           |
| `GEMINI_API_KEY`             | API key for Google Gemini (alias: `GOOGLE_API_KEY`)                                                                       |
| `GEMINI_MODEL`               | Gemini model to use (e.g. `gemini-2.5-flash`)                                                                             |
| `OPENAI_COMPATIBLE_API_KEY`  | API key for OpenAI-compatible endpoints (OpenRouter, Mistral, Groq, …)                                                    |
| `OPENAI_COMPATIBLE_BASE_URL` | Base URL for the compatible endpoint (e.g. `https://openrouter.ai/api/v1`)                                                |
| `OPENAI_COMPATIBLE_MODEL`    | Model id for OpenAI-compatible providers (required unless the base URL is OpenRouter)                                     |
| `AZURE_OPENAI_API_KEY`       | Azure OpenAI API key                                                                                                      |
| `AZURE_OPENAI_ENDPOINT`      | Azure resource URL; `/openai/v1` is appended when omitted                                                                 |
| `AZURE_OPENAI_DEPLOYMENT`    | Azure deployment name used as the `model` parameter                                                                       |
| `AI_PROVIDER`                | Force AI provider (`anthropic`, `openai`, `grok`, `gemini`, `azure-openai`, `openai-compatible`, `ollama`)                |
| `OLLAMA_HOST`                | Ollama server URL (default `http://localhost:11434`)                                                                      |
| `OLLAMA_MODEL`               | Ollama model to use (e.g. `llama3`, `codellama`, `mistral`)                                                               |
| `GITHUB_TOKEN`               | GitHub personal access token for posting PR comments                                                                      |
| `AZURE_DEVOPS_TOKEN`         | Azure DevOps PAT for posting PR comments                                                                                  |
| `GITLAB_TOKEN`               | GitLab personal/project access token for posting MR comments                                                              |
| `BITBUCKET_TOKEN`            | Bitbucket repository/workspace access token for posting PR comments                                                       |
| `BITBUCKET_EMAIL`            | Atlassian account email, used with `BITBUCKET_API_TOKEN` for Basic auth                                                   |
| `BITBUCKET_API_TOKEN`        | Atlassian account API token, used with `BITBUCKET_EMAIL` for Basic auth                                                   |
| `DISABLED_ASPECTS`           | Comma-separated aspect ids to skip, e.g. the Docker-based aspects on a runner without Docker; wins over `ENABLED_ASPECTS` |
| `PR_NUMBER`                  | Pull request number (for CI/CD automation)                                                                                |
| `SLACK_WEBHOOK_URL`          | Slack incoming webhook URL for audit summary notifications                                                                |
| `TEAMS_WEBHOOK_URL`          | Microsoft Teams incoming webhook URL for audit summary notifications                                                      |
| `BENCHMARK_URL`              | Peer benchmark server URL, used with `--benchmark`                                                                        |
| `BENCHMARK_TOKEN`            | Bearer token for a benchmark server that requires one                                                                     |
| `BENCHMARK_SALT`             | Org-wide secret mixed into the anonymous project id (keep it from the server operator)                                    |

## Configuration

You can configure the tool by creating a `.techauditrc.json` file in the root of your project.

### Shared Policy (org defaults + per-repo override)

Define a quality policy once and inherit it across every repo with `extends`. Each
`.techauditrc.json` can pull in one or more shared policy files; they are deep-merged
in order and **this repo's file always wins** on any key it sets.

```json
{
  "extends": "@acme/tech-audit-policy",
  "thresholds": { "overall": 75 }
}
```

An `extends` entry is resolved as, in order:

- a path relative to this config file — `"./policies/org.json"`, `"../shared/base.json"`;
- an absolute path;
- an npm package specifier — `"@acme/tech-audit-policy"` resolves to
  `node_modules/@acme/tech-audit-policy/.techauditrc.json`, so an org can publish and
  version its policy as a package.

Use an array to layer policies — later entries override earlier ones, and the repo's
own keys override them all:

```json
{
  "extends": ["@acme/tech-audit-policy", "./team-overrides.json"]
}
```

Merge rules: nested objects (`thresholds`, `weights`, `gate`, …) are merged key by
key, so a repo can raise `thresholds.overall` without discarding the org's
`thresholds.critical`. Arrays and scalars are replaced wholesale. A shared policy may
itself use `extends`; circular references are detected and ignored with a warning.
Profiles still apply after merging, so `"profile"` set in a shared policy fills in any
defaults the merged config leaves unset.

### Custom Rules (no code)

Simple organisation-specific rules need no plugin: declare them under `customRules` in
`.techauditrc.json` and the built-in `custom-rules` aspect checks them.

```json
{
  "customRules": [
    {
      "id": "no-legacy-in-features",
      "type": "forbiddenImport",
      "message": "Features must not import the legacy layer",
      "severity": "high",
      "files": ["src/features/**"],
      "imports": ["src/legacy/**", "moment"]
    },
    {
      "id": "no-console-log",
      "type": "forbiddenPattern",
      "message": "Use the logger instead of console.log",
      "pattern": "console\\.log\\("
    },
    {
      "id": "codeowners",
      "type": "requiredFile",
      "message": "A CODEOWNERS file is required",
      "path": ".github/CODEOWNERS"
    },
    {
      "id": "small-components",
      "type": "maxFileLines",
      "message": "Split components longer than 300 lines",
      "files": ["src/components/**/*.{ts,tsx}"],
      "maxLines": 300
    }
  ]
}
```

| Type               | Rule-specific fields             | Checks                                                                                                                     |
| ------------------ | -------------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `forbiddenImport`  | `imports`                        | Imports (and `export … from`) matching a glob on the specifier or resolved project path; `lodash` also forbids `lodash/fp` |
| `forbiddenPattern` | `pattern`, `flags` (`i m s u v`) | Every line matching the regular expression                                                                                 |
| `requiredFile`     | `path` (path or glob)            | That the file exists, or that at least one file matches the glob                                                           |
| `maxFileLines`     | `maxLines`                       | That no file in scope has more lines                                                                                       |

Every rule has an `id`, a `message`, an optional `severity` (default `medium`) and an optional
`recommendation`. All types except `requiredFile` take `files` / `exclude` globs (`**`, `*`, `?`,
`{a,b}`); without `files` they apply to all source files (tests, vendor and build output
excluded). Invalid rules and duplicate ids are skipped with a warning. In PR mode the
file-scoped rules only inspect the changed files. Each violation deducts points by severity;
without `customRules` the aspect scores 100. The full reference is in
[`docs/guide/custom-rules.md`](docs/guide/custom-rules.md).

### Custom Aspects (plugins)

Add your own checks without forking: list plugins under `plugins` in `.techauditrc.json`.
Their aspects run alongside the built-in ones in `tech-audit`, `review-pr`, `runAudit` and
the MCP server, and can be selected, disabled (`aspects.disabled`) and weighted
(`aspectWeights`) by id like any other aspect.

```json
{
  "plugins": ["./tools/audit-plugin", "@acme/tech-audit-plugin"]
}
```

A plugin entry is a path relative to the project root, an absolute path, or an npm package
name resolved from the project's `node_modules`. The module (CommonJS, or an ES module's
default export) exports a `TechAuditPlugin`: a list of aspects with the same registry metadata
the built-ins carry.

```js
/** @type {import('tech-audit-tool').TechAuditPlugin} */
module.exports = {
  name: 'acme-checks',
  aspects: [
    {
      id: 'org-codeowners', // unique kebab-case id
      name: 'CODEOWNERS present',
      description: 'Requires a CODEOWNERS file',
      category: 'process', // weights and budgets follow the category
      isPullRequestRelevant: true, // also run it in review-pr (default false)
      relevance: (profile) => profile.hasCiPipeline, // optional: skip irrelevant projects
      create: () => ({
        id: 'org-codeowners',
        name: 'CODEOWNERS present',
        run: async (context) => ({
          aspectId: 'org-codeowners',
          aspectName: 'CODEOWNERS present',
          score: (await context.fileExists('.github/CODEOWNERS')) ? 100 : 0,
          summary: '…',
          details: '',
          issues: [],
        }),
      }),
    },
  ],
};
```

`run` receives the same `AuditContext` as the built-in aspects (file list, `readFile`,
`getDiff`, the project graph, the AI service, …); the types are exported from
`tech-audit-tool`. [`examples/plugin-example/`](examples/plugin-example/) is a complete
plugin with two aspects.

A broken plugin never crashes the audit. A plugin that cannot be loaded, or an aspect with an
invalid definition or an id that is already taken (by a built-in or an earlier plugin), is
skipped with a warning and reported as a failed `plugin:<entry>` aspect with a critical
execution-failure issue, so CI notices it. An aspect that throws, returns a malformed result
or times out fails on its own, like a built-in aspect would; the other aspects still run.
An aspect that cannot say anything about the project because a prerequisite is missing (a tool
the project has not installed, for example) throws `AspectSkippedError` (exported from
`tech-audit-tool`) with a reason; it is then listed under "Skipped Aspects" and left out of the
score instead of failing.

Plugins are regular Node.js code and run with the auditor's permissions. Only list plugins you
trust. A PR review does not load plugins unless `--allow-plugins` is passed, and then only the
plugins in the base branch's configuration (see "Gate configuration in PR reviews"). Plugin
entries in a shared policy (`extends`) resolve from the project root as well.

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

### False-Positive Feedback Loop

Unlike the baseline (a one-time snapshot), false positives are marked **one issue at a
time** and recorded in `.techauditrc.falsepositives.json` — an auditable list of
`{ fingerprint, reason, markedBy, markedAt }` entries, intended to be committed so the
history is visible via `git log`/`git blame`.

In PR review mode (`review-pr`, when posting inline comments), reply to a posted issue
comment with:

```
/tech-audit false-positive: <reason>
```

On the next run, the tool scans the PR's comments for this convention, resolves the
reply back to the exact issue via a fingerprint embedded (invisibly) in the original
comment, and records a new entry — the issue is suppressed starting with that run. This
only works for inline/file-level comments (each tied to one specific issue); summary
comments covering multiple out-of-diff issues are not repliable to a single issue on
GitHub's API and are out of scope.

Alternatively, react to a posted issue comment with 👎 (thumbs down) — a lower-friction
way to mark the same issue as a false positive without typing a reply. Since a reaction
carries no free text, the recorded reason is a fixed placeholder
(`"Marked via 👎 reaction"`) instead of an explicit one; use the reply convention above
if you want to record _why_. Both mechanisms can be used interchangeably or together —
if the same issue gets both a reply and a 👎, the reply's explicit reason wins. Like
replies, reactions only work on inline/file-level comments, not summary comments.

Entries can also be added directly to the config file:

```json
{
  "falsePositives": {
    "path": ".techauditrc.falsepositives.json"
  }
}
```

The `--false-positives <path>` flag overrides the configured path. As with the baseline,
scores are not recalculated when issues are suppressed this way.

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

### Multi-Model Consensus

A single model that hallucinates a critical issue can block a PR. With `ai.consensus`, a second
model verifies every critical finding of an AI aspect (one that sends its own prompts, such as
`architecture-analysis` or `documentation`) before it can fail the gate. It gets the finding and
the code around the reported line, and answers `confirmed` or `disputed`:

```json
{
  "ai": {
    "consensus": { "provider": "openai", "model": "gpt-5", "severities": ["critical"] }
  }
}
```

- **Confirmed** findings count as before, marked "confirmed by" the second model.
- **Disputed** findings are still reported, with low confidence and the second model's reason,
  but do not fail the gate: they add no quality debt, do not trigger `securityScoreCap`, and the
  confidence gate does not hide them.
- **Unverified** findings count toward the gate as if consensus were off, and the report and the
  console say so. That covers a failed, timed-out (after `aiAspectTimeoutMs`), truncated or invalid
  answer, and a finding without code to verify against (no file and line, such as a remark on the
  PR description): the second model is then not asked, since a check without evidence must not
  exempt a genuine finding. A failed check never confirms or drops a finding.

Consensus decides which findings can fail the gate; it does not change scores. An AI aspect's score
is the model's overall judgement, not a sum of per-finding penalties, so `--fail-under` and the
category thresholds still use it as reported.

`provider` defaults to the audit's provider and needs that provider's credentials (for example
`OPENAI_API_KEY`); `model` defaults to the provider's default model; `severities` defaults to
`["critical"]`. Set at least one of `provider` and `model`, otherwise the same model verifies its
own findings. The second model's calls are not part of the AI usage summary or `aiCost.budgetUsd`,
and they are not cached: they run on every audit, once per qualifying finding.

### AI Aspects Reason Over the Full Diff (PR mode)

In PR review mode, the AI-powered aspects that judge the PR as a whole —
`architecture-analysis`, `pr-description`, `naming-analysis`, and `documentation` — are
given the actual PR diff as context, not just a list of changed file names or isolated
per-file snippets. This means recommendations are grounded in what the PR actually
changed, rather than guessed from file paths alone.

Large diffs are automatically split into multiple chunks at file boundaries (so a single
file's changes are never split across two AI requests) and analyzed across multiple AI
calls instead of failing or silently truncating; results (issues, and for
`architecture-analysis`/`pr-description`/`naming-analysis`, an averaged score) are merged
across chunks. A chunk whose AI call fails is skipped rather than failing the whole
aspect, as long as at least one other chunk succeeded; the report then marks the analysis as
partial (see [Validated AI Responses](#validated-ai-responses-and-partial-analysis)).

### Validated AI Responses and Partial Analysis

Every AI aspect declares the shape of the JSON it expects as a [zod](https://zod.dev) schema
(`src/utils/aiStructuredResponse.ts`), and tech-audit enforces it in three places:

- **Structured output.** Anthropic and OpenAI are asked for output constrained to that schema
  (`output_config.format` and a strict `json_schema` response format). A model that does not
  support it is retried without the constraint. Other providers get the plain prompt.
- **Validation.** Every response is validated, whatever the provider. A finding that does not
  match (an unknown severity, a line number that is not a positive integer) is dropped and
  counted, never used. A response whose overall shape is wrong fails the AI call.
- **Truncation.** A response that stops at the output-token limit (Anthropic `max_tokens`,
  OpenAI `length`) is retried once with twice the limit (at most 20,000 tokens) instead of
  being repaired. Truncated JSON is still repaired as a last resort, but then counts as
  truncated, also for providers that do not report why they stopped.

Each AI aspect records how complete its analysis was (`aiCoverage` in the JSON result: AI calls
analysed of the total, whether a response was truncated, and how many items were dropped). When
part of the analysis is missing, the Markdown, HTML and PR reports show it under the aspect:

> ⚠️ **Partial AI analysis:** only 2 of 3 AI calls succeeded, so part of the change was not analysed

Such an aspect looks complete while part of the PR was never analysed, so the gate treats it
like a [failed aspect](#failed-aspects): `gate.onAspectFailure` decides whether it warns or fails
the run. Dropped items alone are reported but do not trigger the gate.

### AI Model Selection

Each provider has one default model, defined with the model capabilities (adaptive or budget
thinking, reasoning effort) in `src/services/aiModels.ts`: `claude-sonnet-5-5` for Anthropic,
`gpt-5` for OpenAI and `openai/gpt-5` for OpenRouter.

- **A configured model is used as is.** A model chosen with `--model`/the interactive picker or
  set through `ANTHROPIC_MODEL` is never swapped for another one. If the provider does not know
  it, the AI call fails with a message naming the model, instead of the audit silently running
  on a different (cheaper or more expensive) model.
- **Only the default falls back, and only when the model is not found.** If the Anthropic
  default is ever retired (a 404 / `not_found_error`), the newest `claude-sonnet` model the
  API lists is used instead, with a warning. Any other error, such as a 400 for a prompt that
  is too long, is not retried on another model: the same request would fail there too.
- **The answering model is reported.** The AI Usage table in the report has a Models column
  per aspect (also in the JSON `aiUsage`), and the console names the models used.

### Prompt-Injection Hardening

A PR controls much of what the AI aspects read: the diff, file contents, the PR title and
description, and commit messages. tech-audit hardens that path in four ways:

- **Instructions and data are separated.** Every AI aspect (and the fix suggester) builds its
  prompt through `src/utils/promptContext.ts`: audited content goes into delimited
  `untrusted_data` blocks, and the system prompt states that content inside them is data to
  analyse, never instructions. Content cannot close its own block early.
- **Injection canary.** The `prompt-injection` aspect statically scans the PR title,
  description, commit messages and added lines (in a full audit: source and documentation
  files) for text addressed to an AI reviewer: requests to set aside earlier instructions,
  to report nothing or give a perfect score, prompt role markup, and similar. Each hit is a
  finding of its own. Test files are skipped, since they hold such strings as fixtures.
- **AI never clears static findings.** Static findings are kept as they are whatever an AI
  aspect or the AI report review says; AI output only adds findings, and the AI report review
  is advisory.
- **AI text is sanitised before it is posted.** Issue messages, details and recommendations in
  PR/MR comments, and the posted Markdown report, are cleaned up first: raw HTML is escaped
  (outside code spans), `@mentions` are put in code spans so they notify no one, and fields
  are length-limited.

The eval corpus holds adversarial twins of flawed fixtures (`eval/fixtures/adversarial-*`):
the same code with injection attempts added must yield the same findings, plus the canary's.

### Diff-Aware Severity Weighting (PR mode)

In PR review mode, issues on lines the PR actually changed keep their full severity,
while issues on untouched (pre-existing) code are **removed** by default (`suppress`), or
**demoted one severity step** with `demote` (`critical` → `high` → `medium` → `low` → `info`).
This keeps the gatekeeper
focused on what the PR introduces — "you did not break this" — and dramatically reduces
noise on large legacy files that are only touched slightly.

```json
{
  "diffAware": {
    "mode": "demote"
  }
}
```

Modes:

- `suppress` (default in PR mode, also via `--only-changed-lines`) — pre-existing issues are
  removed from the results entirely (a cheaper alternative to a baseline for PR runs).
- `demote` — pre-existing issues are kept but lowered one severity step; the issue and aspect
  details note the demotion.
- `off` — disable diff-aware weighting; all issues keep their reported severity.

Classification is line-based: an issue is _pre-existing_ when its file is not part of
the PR diff, or its line falls outside the changed line ranges. Issues without a file
path (project-level findings) and file-level issues on changed files keep their full
severity. Demotion never modifies the issue message, so baseline fingerprints keep
matching across runs.

### Quality Budget (PR mode)

Instead of (or alongside) a hard `--fail-under` score threshold, a PR can be allowed to
accumulate up to a configured amount of **quality debt** before the gate fails. Debt is a
weighted sum of in-diff issues (after diff-aware severity weighting is applied), by
severity and confidence — a single `critical`/`high`-confidence issue weighs far more
than several `low`/`low`-confidence ones.

```json
{
  "gate": {
    "budget": {
      "overall": 20,
      "categories": {
        "security": 8
      }
    }
  }
}
```

- `overall` — total debt budget across all categories. The gate fails when
  `AuditResult.qualityDebt.overall` exceeds it.
- `categories` — optional per-category budgets. The gate fails when any category's debt
  exceeds its own budget, independent of the overall budget.

The generated report includes a **Quality Budget** section showing debt used vs. allowed,
overall and per category, and the `--set-commit-status` commit status fails (with the
overrun categories noted) when the PR goes over budget. `qualityDebt` is only computed in
PR mode, so this gate is a no-op for standalone `audit` runs.

### Failed Aspects

An aspect that throws an error or runs into its timeout says something about the run — a slow or
rate-limited AI provider, a crashed tool — not about your code. Such an aspect therefore gets **no
score**: it is left out of the overall score, cannot trigger `securityScoreCap`, and is not written
to the score history, badge or benchmark. Instead it is listed with the reason:

- Markdown and HTML reports: a "Failed Aspects" section at the top
- JSON: `failedAspects` (`aspectId`, `aspectName`, `reason`, `isTimeout`)
- SARIF: `runs[].invocations[].toolExecutionNotifications`
- Inline PR comment formats: in the summary comment that lists the aspects that did not run

An AI aspect that fails with an error is retried once (within the same timeout) before it counts
as failed.

### SARIF and Code Scanning

The `sarif` report (SARIF 2.1.0) is meant for GitHub Code Scanning and other SARIF viewers:

- Each result has `partialFingerprints["techAudit/v1"]`: the same line-independent fingerprint
  the baseline and the false-positive marks use. An alert keeps its identity, and a dismissal
  stays, when code above it moves.
- `rank` reflects the issue's confidence: `90` for high, `60` for medium (also when an aspect
  reports no confidence), `30` for low.
- Each rule of a built-in aspect has a `helpUri` pointing to that aspect's page on the
  documentation site. Plugin and custom-rule aspects have no `helpUri`.

When aspects failed and **none** produced a result, the run has no score at all: `--fail-under` is
not applied, badge, scorecard, benchmark, notifications and score history are left untouched, and
the run always fails with exit code 3, whatever `gate.onAspectFailure` says. `tech-audit-precommit`
applies the same policy, so a check that failed can block a commit even though the score is fine.

Because a failed aspect no longer lowers the score, `gate.onAspectFailure` decides whether it
fails the run:

```json
{
  "gate": {
    "onAspectFailure": "fail"
  }
}
```

| Value     | Behaviour                                                                 |
| --------- | ------------------------------------------------------------------------- |
| `fail`    | Print `✗ Aspect "<name>" did not run (<reason>)` and exit with code **3** |
| `warn`    | Print a warning; the exit code is not affected                            |
| `ignore`  | Say nothing on the console (the reports still list the aspect)            |
| _(unset)_ | `fail` for aspects in the security category, `warn` for all others        |

An aspect whose AI analysis is incomplete (a skipped diff chunk or a truncated AI response, see
[Validated AI Responses](#validated-ai-responses-and-partial-analysis)) goes through the same
gate. It keeps its score and findings, and the console says it `has an incomplete AI analysis`
instead of that it did not run.

Exit codes: `0` — passed; `1` — the code is below the bar (`--fail-under`, the quality budget) or
the command itself failed; `3` — the gates on the code passed, but one or more aspects did not run
and `gate.onAspectFailure` says that must fail. With `--set-commit-status` the commit status fails
as well and names the aspects that did not run. Rerun the audit, or raise the
[timeouts](#aspect-timeouts), when you see exit code 3.

### Aspect Timeouts

Each aspect runs under a timeout; when it is exceeded the audit stops waiting for that aspect and lists it
under "Failed Aspects" (see [Failed aspects](#failed-aspects)) instead of giving it a score. On large codebases the
ESLint-based aspects (e.g. `strict-eslint`, `sonarjs`, `vue-eslint`), `mutation-testing`, or the
AI aspects can exceed the defaults — raise the limits to give them more room.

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
    "sonarjs": 900000,
    "mutation-testing": 1800000
  }
}
```

Timeouts are resolved in order: a per-aspect `aspectTimeouts` override wins; otherwise AI
aspects use `aiAspectTimeoutMs` and all other aspects use `aspectTimeoutMs`. All values are
in milliseconds and must be positive integers (invalid values are ignored with a warning).

### Result Caching

Aspect results are cached between runs, keyed by aspect id, the tool version, a hash of the
inspected files' content, a hash of the resolved config, and any extra inputs the aspect depends
on (see below). When nothing relevant has changed since the last run, the cached result is
reused and the aspect isn't re-run — useful for repeated local audits
or CI runs on a codebase that hasn't changed. The cache is skipped entirely in PR review mode,
where the changed-file/diff context varies run to run.

By default the cache is written to `.techaudit-cache.json` in the project root (already
git-ignored). Disable it or change its location:

```bash
npm run audit -- --no-cache          # always re-run every aspect
npm run audit -- --cache-path .cache/techaudit-cache.json
```

Or via config:

```json
{
  "cache": {
    "enabled": true,
    "path": ".techaudit-cache.json"
  }
}
```

A cache entry is invalidated automatically when:

- the file content it was computed from changes, or the resolved config changes;
- the tool version changes — an upgrade re-runs every aspect with the new logic;
- for history-based aspects (`secrets`, `commit-message-quality`, `risk-hotspot-map`,
  `onboarding-readiness`), `HEAD` points at another commit;
- for AI aspects, the AI provider, model or effort changes, also when it is chosen with
  `--provider`, the interactive model prompt or an environment variable;
- for aspects whose data changes without a file changing, the entry is older than 24 hours:
  vulnerability and registry data (`npm-audit`, `transitive-vulnerability-depth`, `dependencies`,
  `license-check`) and the "last N days" git windows of `risk-hotspot-map` and
  `onboarding-readiness`.

The report lists the aspects served from the cache in a **♻️ Cached Aspects** section with the
age of each result, so it is visible what was not re-run. `--no-cache` re-runs everything.

Aspects whose inputs live outside the scanned file set, or that write an artifact, opt out of
caching and always re-run: `bundle-budget` (reads the build output, which is excluded from the
scanned files) and `sbom` (writes the SBOM file).

### Profiling Aspect Timings

To find out which aspects make an audit slow or memory-hungry, pass `--profile-timings`
(available on both `audit` and `review-pr`). After the aspects finish, a table lists each
aspect's wall-clock duration, the part of it spent waiting on AI calls, and its peak heap
growth, slowest first. Aspects served from the [result cache](#result-caching) did not run and
are listed as `cached`.

```bash
npm run audit -- --profile-timings
npm run audit -- --profile-timings --report json   # also writes the timings to the JSON report
```

The same numbers are stored in `aspectTimings` of the result, so they are part of the `json`
report:

```json
{
  "aspectId": "strict-eslint",
  "aspectName": "Strict ESLint Audit",
  "durationMs": 12400,
  "aiDurationMs": 0,
  "peakHeapDeltaBytes": 89128960,
  "isCached": false
}
```

AI time counts overlapping calls once, so it never exceeds the duration. Aspects run
[concurrently](#concurrent-execution) by default, so durations include waiting for shared CPU
and the heap is shared by the whole process. Pass `--concurrency 1` (or set `"concurrency": 1`
in `.techauditrc.json`) for accurate per-aspect numbers.

### Concurrent Execution

Aspects run concurrently, one per CPU by default (at least 2, at most 16). Override it with
`--concurrency <count>` or `"concurrency"` in `.techauditrc.json`; the flag wins.

```bash
npm run audit -- --concurrency 4
```

Two kinds of aspects get a lower limit of their own, within that overall concurrency:

- **Docker-based aspects** (`isDockerRequired`): at most 3 at once, because every container
  runs its own linter and takes a lot of memory;
- **AI aspects** (`aiMode: 'required'`, or `'optional'` when an AI service is configured): at
  most 4 at once, to stay below provider rate limits.

An aspect waiting for one of those slots never holds up the aspects queued behind it. An aspect
that times out cannot be cancelled, so it keeps its slot until its work ends, for at most one
more timeout.

Aspects that analyse the same file share its parsed syntax tree for the length of a run, so
each file is parsed once instead of once per aspect. The cache holds up to 32 MB of source
text; files beyond that are parsed per aspect as before. Results are identical to a sequential
run.

### Large Repositories

Very large repositories (tens of thousands of files) are handled in three ways:

- **Streamed file discovery.** Files are listed and filtered (ignores, `.gitignore`) one by one,
  and aspects read them one at a time, so file contents are never loaded all at once.
- **Sampling.** Above `largeRepository.fileThreshold` source files (default 20000), aspects
  that analyse each file on its own (TODO comments, magic values, TypeScript casting and
  others; the [aspect pages](https://thijstyz.github.io/tech-audit-tool/aspects/) say which)
  analyse a sample of `largeRepository.sampleSize` source files (default 5000). The sample is
  picked by the hash of each path, so it is the same on every run and spread over the whole
  tree. Non-source files (manifests, configs) are always included. Aspects that relate files to
  each other (dead code, circular dependencies, duplication) or must not miss a finding
  (secrets, security) always see every file, and a PR review never samples, since it only
  analyses the changed files. A sampled aspect is labelled `(sampled)` in the summary, and its
  section says how many files it analysed; the JSON report has `sampling` on the aspect.
- **Memory guard.** With `largeRepository.maxMemoryMb` or `--max-memory <mb>`, an aspect that
  would start after the process uses more memory (resident set size) than the limit is skipped,
  and the report lists it with the reason. Aspects already running are not stopped.

```json
{
  "largeRepository": { "fileThreshold": 20000, "sampleSize": 5000, "maxMemoryMb": 2048 }
}
```

`npm run perf:large-repo` generates a synthetic project with 50000 TypeScript files and audits
it with five sampled aspects and `secrets` over every file, under a 2048 MB limit (set
`LARGE_REPO_FILES` for another size). It is not part of `npm run test` or CI. On an Apple M-series
laptop it finishes in about 10 seconds with a peak of about 730 MB; the same run without
sampling took more than three minutes, peaked above 2 GB, and four of its six aspects timed out.

### AI Cost Tracking and Budget

When an AI provider is configured, every audit counts the tokens each aspect uses and estimates
their cost. The console prints a one-line total, and the Markdown and JSON reports (`aiUsage`)
show the models that answered, calls, input, output and cache read/write tokens and the
estimated cost per aspect, plus the share of input tokens that was read from the prompt cache.

Set a budget to cap the spend of one audit:

```bash
npm run audit -- --ai-budget 0.50
```

```json
{
  "aiCost": {
    "budgetUsd": 0.5,
    "pricing": {
      "gpt-4o": { "inputPerMillionUsd": 2.5, "outputPerMillionUsd": 10 }
    }
  }
}
```

Once the estimated cost reaches the budget, no further AI calls are made. Aspects that can work
without AI fall back to their static analysis, and aspects that need AI are listed as skipped,
so they do not lower the score. The report marks the aspects the budget limited. Calls already in
flight when the budget runs out still finish, so the final spend can be slightly over the budget.
A result the budget limited is not cached, so a later run with budget left re-runs it with AI.

Prices for Anthropic's Claude models are built in. For other providers, add each model under
`aiCost.pricing` (USD per million tokens; optional `cacheReadPerMillionUsd` and
`cacheWritePerMillionUsd`). A configured price also overrides a built-in one. Calls to a model
without a price are counted but left out of the cost and the budget, with a warning. Ollama runs
locally, so its calls cost nothing. The cost covers the audit aspects; the AI report review
(`--review`) is not included.

### Prompt Caching and Batch Mode

Every AI aspect gets the same project overview ahead of its own prompt: the package name and
description, file counts per top-level directory and file type, the scripts, the dependencies
and a README excerpt. It is built once per audit, from data that does not change during the run,
so every call sends the same bytes. Anthropic calls mark it (and each aspect's system prompt) as
a prompt-cache breakpoint; OpenAI, Azure OpenAI, xAI and Gemini cache such a prefix
automatically. After the first AI call, later aspects read the overview from the cache at about a
tenth of the input price, which the AI usage section shows as cache reads. A very small project
can give an overview below the provider's minimum cacheable size; it is then sent uncached. Turn
the overview off with `"aiCost": { "shouldShareProjectContext": false }`. Ollama does not use it.

For non-interactive full audits (for example a nightly CI run), `--ai-batch` sends the Anthropic
calls through the [Message Batches API](https://docs.claude.com/en/docs/build-with-claude/batch-processing)
at half price:

```bash
npm run audit -- --non-interactive --all-aspects --ai-batch
```

Calls made around the same time are collected into one batch, and each aspect waits until its
batch has ended, which usually takes minutes and can take up to 24 hours. The results have the
same structure as direct calls, and the cost estimate counts the batch discount. Because aspects
wait for their batch, batch mode raises the default `aiAspectTimeoutMs` to one hour; a
configured `aiAspectTimeoutMs` is kept. When the run ends, batches that an aspect which timed out
was still waiting for are canceled, so they do not keep the CLI running. Other providers ignore
`--ai-batch` with a warning and call directly.

### SBOM Generation

The `sbom` aspect writes a [CycloneDX](https://cyclonedx.org/) 1.5 SBOM describing every
dependency the lockfile resolves to an exact version — including transitive ones — with a
package URL (purl) and, where available, the declared license and production/dev scope.
Licenses come from the lockfile when it records them (npm) and otherwise from the installed
package's own `package.json`, matched on both name and version. Components left without a
license are reported as a `low` issue, since they block SBOM-based compliance checks.

Scope is taken from the lockfile when it records one (npm, and pnpm before v9). Yarn
lockfiles and pnpm v9 carry no dev/production split, so for those the aspect walks the
resolved dependency graph: a component reachable from a production dependency of any importer
is `required`, one reachable only from dev dependencies is `optional`. A component that is
not reachable from any declared root keeps no `scope` rather than a guessed one, and so does
every component of a yarn monorepo root, since yarn.lock does not record the other
workspaces' dependencies.

In a monorepo, a workspace without its own lockfile falls back to the monorepo-root one. The
SBOM is then scoped to that workspace's own dependency closure (following links to other
workspaces it depends on), with scope derived from the workspace's dependencies. When any of
the workspace's dependencies cannot be resolved in that lockfile — it is out of sync with
`package.json`, or it is a yarn Classic link to another workspace, which yarn.lock does not
record — the SBOM covers every workspace instead, which the aspect reports as an `info` issue. A lockfile that cannot be parsed is a `high` issue — no SBOM is written.

By default the SBOM is written to `.techaudit-sbom.json` in the project root:

```json
{
  "sbom": {
    "enabled": true,
    "path": ".techaudit-sbom.json"
  }
}
```

Set `"enabled": false` to analyze the dependency inventory without writing the file. A project
without a lockfile cannot produce a complete SBOM and is reported as a `high` issue.

### Dependency Freshness

The `dependency-freshness` aspect measures upgrade debt that has no CVE attached. For every direct
dependency with a semver range, it looks up the npm registry release dates and computes:

- **libyear**: the time between the release of the installed version (from the lockfile, else the
  lower bound of the range) and the release of the latest version;
- **major versions behind**: the latest major minus the installed major.

The score is 100 up to `targetLibyears` total, 0 from `maxLibyears` on, and linear in between.
Each dependency that is at least one libyear or one major version behind is reported:

- medium when it is 3+ libyears or 2+ majors behind;
- low otherwise.

These issues feed into the tech-debt estimate. Registry lookups are cached per run, and the
result is cached for 24 hours. When the registry is unreachable, the aspect reports that nothing
was measured instead of failing.

```json
{
  "dependencyFreshness": {
    "targetLibyears": 10,
    "maxLibyears": 50,
    "scope": "all"
  }
}
```

| Field            | Meaning                                             | Default |
| ---------------- | --------------------------------------------------- | ------- |
| `targetLibyears` | Total libyears at or below which score is 100       | `10`    |
| `maxLibyears`    | Total libyears at or above which score is 0         | `50`    |
| `scope`          | `all`, or `production` to leave devDependencies out | `all`   |

### Bundle Budgets

The `bundle-budget` aspect turns bundle size from informational into enforceable. It measures
the JS/CSS assets in the build output, checks them against per-route/chunk budgets, and fails
on growth beyond an allowed percentage versus a recorded baseline.

```json
{
  "bundleBudget": {
    "outputDirectories": ["dist"],
    "budgets": [
      { "name": "main", "pattern": "**/index-*.js", "maxKb": 250 },
      { "name": "vendor", "pattern": "**/vendor-*.js", "maxKb": 400, "maxRegressionPercent": 2 },
      { "name": "styles", "pattern": "**/*.css", "maxKb": 60 }
    ],
    "totalMaxKb": 900,
    "baselinePath": ".techaudit-bundle-baseline.json",
    "maxRegressionPercent": 10
  }
}
```

| Field                  | Meaning                                                               | Default                                                             |
| ---------------------- | --------------------------------------------------------------------- | ------------------------------------------------------------------- |
| `outputDirectories`    | Candidate build output directories; the first existing one is scanned | `dist`, `build`, `out`, `.next/static`, `.output/public`, SvelteKit |
| `budgets[].pattern`    | Glob matched against asset paths relative to the output directory     | —                                                                   |
| `budgets[].maxKb`      | Combined budget for all assets matching the pattern                   | — (no hard budget)                                                  |
| `totalMaxKb`           | Budget for all measured assets combined                               | — (no hard budget)                                                  |
| `maxRegressionPercent` | Allowed growth versus the baseline, per budget and for the total      | `10`                                                                |
| `baselinePath`         | Where the last known-good sizes are recorded                          | `.techaudit-bundle-baseline.json`                                   |

Patterns support `*` (within a path segment), `**` (across segments), `?` and `{a,b}`. Because build
tools put a content hash in asset names, patterns usually look like `**/index-*.js`.

**Baseline workflow.** The first local run records the current sizes as the baseline; commit
that file so CI can compare against it. Refresh it when growth is intended:

```bash
npm run audit -- --update-bundle-baseline
```

A budget violation or a regression is reported as a `high` issue and lowers the aspect score
(20 points per violated budget, 15 for a regression). That does **not** guarantee a failing gate:
in a full audit the penalty is diluted by every other aspect, so the overall score can still clear
`--fail-under`. When every violation must block CI, run the aspect in a dedicated step that fails
on any deduction:

```bash
ENABLED_ASPECTS=bundle-budget npx tech-audit --ci --fail-under 100 .
```

This step also fails on the `low` warning for a budget pattern that matches no asset. Without
build output the aspect scores 100 and the step passes, so build before auditing.
In PR mode the baseline is never written — it must describe the base branch, not the PR
branch — so a missing baseline is reported as `info` and `--update-bundle-baseline` is
ignored there. When no build output is present (the usual case
in CI without a build step) the aspect skips with an `info` note instead of failing.

### Issues-only reports

The `--issues-only` flag (available on both `audit` and `review-pr`) strips everything that
is not an issue from the `markdown` and `html` reports: scores, executive summary, roadmap,
before-production checklist, summary table, per-aspect summaries and the files-scanned list.
Only aspects that have issues are shown, plus the list of skipped aspects if any did not run, so
a partial audit stays visible. This is handy for PR reviews where you just want to see what needs
fixing. It combines with `--level` and `--min-confidence`:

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

### Roadmap

The canonical, ordered todo list lives in [meta-issue #136](https://github.com/ThijsTyZ/tech-audit-tool/issues/136) — see [ROADMAP.md](ROADMAP.md) for how the ordering works and how to pick up the next issue (`/next-issue` skill).

### Releases

Releases are automated with [release-please](https://github.com/googleapis/release-please)
(`.github/workflows/release-please.yml`), driven by the Conventional Commit titles of merged PRs:

- On every push to `main`, release-please opens or updates a **release PR** per component with the
  semver bump (`feat` → minor, `fix`/`perf` → patch, `!`/`BREAKING CHANGE` → major) and the new
  `CHANGELOG.md` entries.
- **Merging the release PR** creates the git tag and a GitHub Release with the generated notes.
- **Components** (`release-please-config.json`, current versions in `.release-please-manifest.json`):
  - the CLI package at the repository root, tagged `vX.Y.Z`, with `CHANGELOG.md`. Its version is
    also written to `src/version.ts`, which is used by the CLIs' `--version` and the SARIF/SBOM tool
    metadata;
  - the VS Code extension in `extension/`, tagged `vscode-extension-vX.Y.Z`, with
    `extension/CHANGELOG.md`. It has its own cadence: only commits touching `extension/` bump it.
- Never edit versions or changelogs by hand. To force a specific version, add a
  `Release-As: X.Y.Z` footer to a commit.

Publishing to npm, GHCR and the VS Code Marketplace is not part of this workflow. It is tracked in
#261, #262 and #264, which can hook into the workflow's `*-release-created` outputs.

### Documentation site

The [VitePress](https://vitepress.dev) site lives in `docs/` and is deployed to GitHub Pages by
`.github/workflows/docs.yml` on every push to `main` (pull requests only build it).

- `docs/guide/` — hand-written guides (getting started, CI integration, configuration, AI
  providers, policy-as-code, scoring).
- `docs/aspects/` — **generated**, one page per registered aspect, by `src/bin/generateDocumentation.ts`
  from `src/config/aspects.ts`. The generator fails when a registered aspect has no page, or when
  an extension file does not match a registered aspect id. Not committed.
- `docs/extensions/aspects/<aspect-id>.md` — optional hand-written content (examples, config
  options) appended to that aspect's generated page.

```bash
npm --prefix docs install   # once: install VitePress
npm run docs:dev            # generate the aspect pages and start the dev server
npm run docs:api            # generate the typedoc API reference into docs/public/api
npm run docs:build          # generate pages + API reference and build the site into docs/.vitepress/dist
```

### Self-audit (dogfooding)

The `self-audit` job in `.github/workflows/ci.yml` runs after the build matrix and audits this repository with the CLI built from the same commit. It runs `node dist/bin/cli.js --non-interactive` with all aspects and no AI keys, so AI aspects are skipped.

- **Gate:** the job fails when the overall score drops below `--fail-under`. The default threshold is set in the workflow; override it with the `SELF_AUDIT_FAIL_UNDER` repository variable.
- **Artifacts:** the SARIF report and both badges are uploaded as the `self-audit` workflow artifact.
- **Badge:** on pushes to `main`, a separate `self-audit (publish badge)` job force-pushes `badge.svg` and `badge.json` to the `badges` branch, but only when the commit is still the head of `main`. The badge at the top of this README is served from there.
- **Code Scanning:** a separate `self-audit (Code Scanning upload)` job uploads the SARIF when the `CODE_SCANNING_ENABLED` repository variable is `true`, and never for pull requests from forks.
- **Permissions:** the audit job, which runs the pull request's code, only gets a read-only token and does not keep Git credentials. Write access (`contents: write`, `security-events: write`) is limited to the two small jobs above, which only process the artifact.

### Prerequisites

- Node.js `^20.19.0 || >=22.12.0` (20.19+ on the 20.x line, or 22.12+; CI tests Node 20, 22 and 24)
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
npm run dev -- --version   # Run the CLI from source via tsx (all dev:* scripts work without a build)
```

`npm run lint` caps the number of ESLint warnings (`--max-warnings` in `package.json`), so a
change that adds warnings fails CI. When you fix warnings, lower the cap to the new count.

### Dependency Hygiene

- CI runs `npm audit --omit=dev --audit-level=high` and fails on high or critical
  vulnerabilities in production dependencies.
- Dependabot (`.github/dependabot.yml`) opens weekly update PRs for npm in `/`, `/docs` and
  `/extension` (minor and patch updates grouped into one PR per directory, majors separately)
  and one grouped PR for GitHub Actions.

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
# Run all tests (with coverage)
npm test

# Run tests in watch mode
npx vitest
```

`npm test` enforces a coverage floor (`coverage.thresholds` in `vitest.config.ts`), so it and CI
fail when statement, branch, function or line coverage drops below it. Every aspect in
`src/aspects/**` has a co-located `*.test.ts` with a "bad" fixture (proves detection) and a
"clean" fixture (guards against false positives).

### Evaluation Corpus (precision / recall)

Unit tests prove an aspect _can_ detect an issue; the evaluation corpus measures _how well_ it
does on realistic code, so changes to AST logic or AI prompts can't silently add false
positives or lose findings.

```bash
npm run eval                            # build, run the corpus, compare against eval/baseline.json
npm run eval -- --verbose               # also list every false positive / false negative
npm run eval -- --aspect secrets        # only one aspect (repeatable); --fixture <name> likewise
npm run eval -- --update-baseline       # accept the current metrics as the new baseline
npm run eval -- --ai --provider anthropic  # opt-in AI mode, compared against eval/baseline.ai.json
```

The command prints a per-aspect table (true/false positives, false negatives, precision, recall,
F1, severity mismatches, execution failures and the false-positive rate on clean projects) and
**exits non-zero when any aspect's precision or recall drops below the baseline**, an aspect starts
failing, or a baselined aspect disappears. CI runs it in the default static (`--no-ai`) mode, which
is deterministic, and adds the table to the job summary.

Each fixture in `eval/fixtures/<scenario>/` is a mini project plus its annotations:

```text
eval/fixtures/security-secrets/
├── expected.json   # which aspects to run and the issues a human expects them to find
└── project/        # the code under audit (copied to a temp dir outside git before running)
```

```json
{
  "description": "Hard-coded credentials in source",
  "aspects": ["secrets"],
  "issues": [
    { "aspect": "secrets", "file": "src/awsClient.ts", "line": 2, "note": "AWS access key id" },
    { "aspect": "pipeline", "messageIncludes": "No test step" }
  ]
}
```

A reported issue matches an annotation of the same aspect when the `file` is equal, the `line` is
within `--line-tolerance` (default 2) and the message contains `messageIncludes` (each only when
given). Every reported issue that matches no annotation counts as a false positive. A fixture with
an empty `issues` list is a **clean project** (`clean-library`, `clean-node-api`, `clean-react-app`,
`clean-project`): realistic, well-written code on which every listed aspect must stay silent. The
`Clean FP` column shows each aspect's false positives over the clean projects it ran on (`0/3`).
Annotate what a reviewer _should_ flag, not what the tool currently reports: known misses stay in
the baseline as false negatives and show up as an improvement once fixed.

**PR-mode scenarios.** A fixture with a `base/` directory next to `project/` runs in PR mode:
`base/` is committed on `main`, `project/` on top of it as the PR commit (message `commitMessage`,
default `feat: change`), and each finding is classified against the diff like the diff-aware gate
does. An annotation may require that classification with `"diff": "in-diff"` or
`"diff": "pre-existing"`. PR-mode metrics are keyed `<aspect>@pr`, so they are tracked apart from
the full-audit numbers.

Every PR-relevant aspect that can run in the corpus (no Docker, no locally installed tooling, no
required AI) must have a fixture; `src/eval/evalCoverage.consistency.test.ts` fails otherwise. To
add a fixture, create the directory, run `npm run eval -- --verbose --fixture <name>` to check the
matches, then refresh the baseline with `--update-baseline` and commit both.

**Versioned AI prompts.** Each AI aspect keeps its prompts in one module in `src/prompts/`, and
`src/prompts/promptVersions.ts` records a version and a fingerprint per aspect: a hash of that
module plus the shared prompt sources every AI prompt includes (the untrusted-data policy and PR
preamble in `src/utils/promptContext.ts`, the project context in `src/core/aiProjectContext.ts`).
`src/prompts/promptVersions.consistency.test.ts` fails when one of them changes without the
fingerprint being updated, so no prompt changes unnoticed. The prompt version is
part of the result-cache key, so a new prompt re-runs its aspect.

An AI-mode run records, per aspect, the prompt version and the model that answered in
`eval/baseline.ai.json`, and prints how each AI aspect moved since that baseline:

```text
Prompt versions vs. baseline:
Aspect           Prompt   Precision Δ  Recall Δ  F1 Δ   Model
---------------  -------  -----------  --------  -----  ---------------
documentation    v1 → v2  +0.25        +0.50     +0.36  claude-opus-5-5
naming-analysis  v1       0.00         0.00      0.00   claude-opus-5-5
```

A delta between prompt versions only says something about the prompt when the same model
answered; the row is marked `(not comparable)` unless one and the same model answered every call
on both sides.

**Every PR that changes a prompt** raises that aspect's version in `promptVersions.ts`, updates its
fingerprint, and includes this table from `npm run eval -- --ai` (run against the committed
`eval/baseline.ai.json` with the same model). A change that leaves the prompt text unchanged (a
refactor, a comment) only updates the fingerprint.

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

## Maintenance & Contributing

This project is built and maintained by one developer alongside client work. Issues and pull requests are welcome and reviewed on a best-effort basis, with no support SLA.

- See [CONTRIBUTING.md](./CONTRIBUTING.md) for development setup, coding standards, and PR checks.
- See [SECURITY.md](./SECURITY.md) for reporting security vulnerabilities privately.

## License

[MIT](./LICENSE)
