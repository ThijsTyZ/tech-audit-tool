# Programmatic API

Use Tech Audit Tool as a library from scripts, plugins and other tools. The full reference is in
the [API documentation](/api/index.html){target="\_self"}.

## runAudit

`runAudit` audits one project and returns its `AuditResult`: the overall score, a result per
aspect with its issues, production readiness, and tech debt (or quality debt in pull-request
mode).

```js
const { runAudit } = require('tech-audit-tool');

const result = await runAudit({
  projectPath: '.',
  aspectIds: ['typescript', 'secrets', 'todo-comments'],
});

console.log(result.overallScore);
for (const aspect of result.aspects) {
  console.log(aspect.aspectId, aspect.score, aspect.issues.length);
}
```

| Option                    | Description                                                                                                          | Default                                                       |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `projectPath`             | Project directory to audit                                                                                           | required                                                      |
| `aspectIds`               | [Aspect ids](../aspects/) to run; unknown ids throw                                                                  | every aspect that applies to the project, except Docker-based |
| `aiService`               | An AI provider such as `new AnthropicService(apiKey)`, or any object implementing `AiService`                        | none: AI-assisted analysis is skipped                         |
| `config`                  | Keys that override the project's `.techauditrc.json`                                                                 | —                                                             |
| `pullRequestBase`         | Base branch: audit only the changes against it                                                                       | — (full audit)                                                |
| `pullRequestHead`         | Head ref for a pull-request audit                                                                                    | `HEAD`                                                        |
| `shouldUseCache`          | Reuse and update the result cache                                                                                    | `false`                                                       |
| `shouldApplySuppressions` | Remove issues in the baseline, marked as false positives, or below `gate.minConfidence`. Scores are not recalculated | `true`                                                        |

Unlike the CLI, `runAudit` writes no report or SBOM (unless `config` sets `sbom.enabled: true`), posts nothing to a pull request, records no score
history and does not set `process.exitCode`: gate on the returned score yourself.
Docker-based aspects passed in `aspectIds` are skipped when Docker is unavailable; they are
listed in the result's `skippedAspects` with the reason and do not count towards
`overallScore`. The same goes for aspects that threw or timed out: they are listed in
`failedAspects` and `gate.onAspectFailure` is not applied for you. Progress is
logged to the console while aspects run.

## With AI

```js
const { AnthropicService, runAudit } = require('tech-audit-tool');

const result = await runAudit({
  projectPath: '.',
  aiService: new AnthropicService(process.env.ANTHROPIC_API_KEY),
});
```

`OpenAiService`, `GrokService`, `GeminiService`, `AzureOpenAiService`,
`OpenAiCompatibleService` and `OllamaService` are exported as well.

## Stability

Everything exported from the package entry point is public and follows semantic versioning.
Modules under `dist/` that the entry point does not export are internal and can change in any
release, so don't import them directly.
