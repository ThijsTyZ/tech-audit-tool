# Plugins

Plugins add custom aspects without forking the tool. Their aspects run alongside the built-in
ones in `tech-audit`, `review-pr`, [`runAudit`](./programmatic-api) and the MCP server, and are
selected, disabled (`aspects.disabled`) and weighted (`aspectWeights`) by id like any other
aspect.

For simple checks (forbidden imports or patterns, required files, file-length limits) you do not
need a plugin: declare them as [custom rules](./custom-rules) instead.

## Configure

List plugins under `plugins` in `.techauditrc.json`:

```json
{
  "plugins": ["./tools/audit-plugin", "@acme/tech-audit-plugin"]
}
```

| Entry                     | Resolved as                                                       |
| ------------------------- | ----------------------------------------------------------------- |
| `./tools/audit-plugin`    | A path relative to the project root (also in `extends`d policies) |
| `/opt/audit/plugin.js`    | An absolute path                                                  |
| `@acme/tech-audit-plugin` | An npm package from the project's `node_modules`                  |

## Write a plugin

A plugin module exports a `TechAuditPlugin` — as `module.exports`, or as the default export of
an ES module. Each aspect carries the registry metadata of the built-in aspects:

| Field                   | Description                                                                   |
| ----------------------- | ----------------------------------------------------------------------------- |
| `id`                    | Unique kebab-case id; must not collide with a built-in or another plugin      |
| `name`                  | Display name                                                                  |
| `description`           | Optional one-line description                                                 |
| `category`              | One of the [categories](./scoring); weights and budgets follow it             |
| `isPullRequestRelevant` | Also run the aspect in `review-pr` (default `false`)                          |
| `relevance`             | Optional `(profile) => boolean`: skip the aspect for projects it does not fit |
| `create`                | Returns the `AuditAspect`; its `id` must equal the definition's `id`          |

```js
/** @type {import('tech-audit-tool').TechAuditPlugin} */
module.exports = {
  name: 'acme-checks',
  aspects: [
    {
      id: 'org-codeowners',
      name: 'CODEOWNERS present',
      category: 'process',
      create: () => ({
        id: 'org-codeowners',
        name: 'CODEOWNERS present',
        run: async (context) => {
          const hasOwners = await context.fileExists('.github/CODEOWNERS');
          return {
            aspectId: 'org-codeowners',
            aspectName: 'CODEOWNERS present',
            score: hasOwners ? 100 : 0,
            summary: hasOwners ? 'Code owners are defined.' : 'No CODEOWNERS file found.',
            details: '',
            issues: hasOwners ? [] : [{ severity: 'high', message: 'No CODEOWNERS file' }],
          };
        },
      }),
    },
  ],
};
```

`run` receives the same `AuditContext` as the built-in aspects: the project's files,
`readFile`, `fileExists`, `getChangedFiles`/`getDiff` in pull-request mode, the shared project
graph and the configured AI service. `TechAuditPlugin`, `PluginAspectDefinition`,
`AuditAspect`, `AuditContext` and `AspectResult` are exported from `tech-audit-tool` (see the
[API reference](/api/index.html){target="\_self"}). In TypeScript, write
`export default { aspects: [...] } satisfies TechAuditPlugin` and ship the compiled JavaScript.

The repository contains a complete example with two aspects in
[`examples/plugin-example/`](https://github.com/ThijsTyZ/tech-audit-tool/tree/main/examples/plugin-example).

Long-running processes (the MCP server, repeated `runAudit` calls) reload a CommonJS plugin and
the modules it loaded on every audit, so edits take effect without a restart. ES modules cannot
be evicted from Node's module cache; restart the process after editing an ES module plugin.

Plugin aspects always run: the result cache (`--cache`) does not hash plugin code, so their
results are never reused from it.

## Failure handling

A broken plugin never crashes an audit:

- A plugin that cannot be loaded, an aspect with an invalid definition, or an id that is already
  taken is skipped with a warning. It is reported as a failed `plugin:<entry>` aspect with a
  critical execution-failure issue, so a CI gate notices it.
- An aspect whose `create()` throws, that returns a malformed result, throws in `run` or times
  out fails on its own, exactly like a failing built-in aspect. The other aspects still run.
- Every issue needs a known `severity` and a `message`. Scores outside 0–100 are clamped; the
  result's `aspectId` and `aspectName` are always the plugin aspect's own.

## Security

Plugins are regular Node.js code and run with the permissions of the process that runs the
audit, including its tokens and API keys. Only list plugins you trust. A PR review does not
load plugins unless `--allow-plugins` is passed, and then only the plugins in the base branch's
configuration; see the [trust model](./trust-model).
