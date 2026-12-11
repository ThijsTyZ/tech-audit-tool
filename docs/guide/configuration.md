# Configuration reference

Configure the tool with a `.techauditrc.json` file in the project root. Every key is optional.

```json
{
  "extends": "@acme/tech-audit-policy",
  "profile": "production",
  "aspects": { "disabled": ["mutation-testing"] },
  "ignore": ["generated/**"],
  "thresholds": { "overall": 70, "critical": { "security": 60 } },
  "weights": { "security": 3 },
  "aspectWeights": { "secrets": 4 },
  "aspectTimeouts": { "strict-eslint": 900000 },
  "gate": { "minConfidence": "medium", "budget": { "overall": 20 } },
  "diffAware": { "mode": "suppress" }
}
```

## Profiles

A profile fills in defaults for thresholds, category weights and disabled aspects. Keys set in
the config file win over the profile.

| Profile      | Overall threshold | Notes                                                            |
| ------------ | ----------------- | ---------------------------------------------------------------- |
| `prototype`  | 30                | Lower weights; skips `license-check`, `strict-eslint`, `sonarjs` |
| `startup`    | 50                | Security threshold 40                                            |
| `production` | 65                | Security 60, quality 50; security score cap 55                   |
| `enterprise` | 75                | Security 70, privacy 60, quality 60, architecture 50; cap 50     |

## Keys

| Key                                | Description                                                                       |
| ---------------------------------- | --------------------------------------------------------------------------------- |
| `extends`                          | Shared policy file(s) to inherit from — see [Policy as code](./policy-as-code)    |
| `profile`                          | `prototype`, `startup`, `production` or `enterprise`                              |
| `aspects.enabled`                  | Only run these [aspect ids](../aspects/)                                          |
| `aspects.disabled`                 | Never run these aspect ids                                                        |
| `ignore`                           | Glob patterns excluded from the scanned files                                     |
| `thresholds.overall`               | Minimum overall score (0–100)                                                     |
| `thresholds.critical`              | Minimum score per category                                                        |
| `weights`                          | Weight per category in the overall score — see [Scoring](./scoring)               |
| `aspectWeights`                    | Weight per aspect id; overrides the category weight                               |
| `securityScoreCap`                 | Cap the overall score when a security aspect reports a `critical` issue           |
| `concurrency`                      | Number of aspects run in parallel (default: CPU count, 2–16; `--concurrency`)     |
| `aspectTimeoutMs`                  | Timeout for regular aspects (default 180000)                                      |
| `aiAspectTimeoutMs`                | Timeout for AI-assisted aspects (default 300000)                                  |
| `aspectTimeouts`                   | Timeout per aspect id                                                             |
| `aiCost.budgetUsd`                 | Stop AI calls once their estimated cost reaches this many USD (`--ai-budget`)     |
| `aiCost.pricing`                   | USD per million tokens per model id; extends the built-in Claude prices           |
| `aiCost.shouldShareProjectContext` | Send every AI aspect the same cacheable project overview (default `true`)         |
| `ai.consensus`                     | Second model verifies critical AI findings before they fail the gate (see README) |
| `licenses.allowed` / `.highRisk`   | Extra allowed and high-risk SPDX licenses for `license-check`                     |
| `baseline.path`                    | Baseline file of suppressed issues (default `.techauditrc.baseline.json`)         |
| `falsePositives.path`              | Recorded false positives (default `.techauditrc.falsepositives.json`)             |
| `gate.minConfidence`               | Hide issues below `low`, `medium` or `high` confidence                            |
| `gate.budget`                      | Quality-debt budget for PR mode, `overall` and per `categories`                   |
| `gate.onAspectFailure`             | `fail`, `warn` or `ignore` when an aspect threw or timed out (see Scoring)        |
| `diffAware.mode`                   | PR mode handling of pre-existing issues: `suppress` (default), `demote` or `off`  |
| `cache.enabled` / `cache.path`     | Result cache between runs (default `.techaudit-cache.json`)                       |
| `largeRepository`                  | Sampling and memory limit for very large repositories (`--max-memory`)            |
| `prSize`                           | Thresholds for the `pr-size` aspect                                               |
| `sbom`                             | Output settings for the `sbom` aspect                                             |
| `bundleBudget`                     | Budgets for the `bundle-budget` aspect                                            |
| `dependencyFreshness`              | libyear score thresholds for the `dependency-freshness` aspect                    |
| `techDebt`                         | Hourly rate and estimates for the tech-debt report                                |
| `remediation`                      | Guardrails for `--apply-fixes` / `--fix-pr`                                       |
| `customRules`                      | Declarative rules without code — see [Custom rules](./custom-rules)               |
| `plugins`                          | Plugins with custom aspects — see [Plugins](./plugins)                            |

Per-aspect options are documented on the [aspect pages](../aspects/).

## Environment variables

| Variable           | Description                                                              |
| ------------------ | ------------------------------------------------------------------------ |
| `ENABLED_ASPECTS`  | Comma-separated aspect ids to run; takes precedence over `--all-aspects` |
| `DISABLED_ASPECTS` | Comma-separated aspect ids to skip; wins over `ENABLED_ASPECTS`          |
| `LEVEL_FILTER`     | Severity levels to include in the report                                 |
| `PR_NUMBER`        | Pull request number for CI automation                                    |

AI provider and platform token variables are listed under [AI providers](./ai-providers) and
[CI integration](./ci-integration).
