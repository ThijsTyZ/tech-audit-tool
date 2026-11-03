# Custom rules

Most organisation-specific rules are simple: "features may not import the legacy layer", "no
`console.log`", "every repo has a CODEOWNERS file", "components stay under 300 lines". Declare
them under `customRules` in `.techauditrc.json` and the built-in `custom-rules` aspect checks
them. No plugin code needed; for anything more involved, write a [plugin](./plugins).

```json
{
  "customRules": [
    {
      "id": "no-legacy-in-features",
      "type": "forbiddenImport",
      "message": "Features must not import the legacy layer",
      "severity": "high",
      "recommendation": "Use the replacement in src/core instead.",
      "files": ["src/features/**"],
      "imports": ["src/legacy/**", "moment"]
    },
    {
      "id": "no-console-log",
      "type": "forbiddenPattern",
      "message": "Use the logger instead of console.log",
      "pattern": "console\\.log\\(",
      "exclude": ["scripts/**"]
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

## Fields shared by every rule

| Field            | Required | Description                                                             |
| ---------------- | -------- | ----------------------------------------------------------------------- |
| `id`             | yes      | Unique identifier; prefixed to every issue (`[no-console-log] …`)       |
| `type`           | yes      | `forbiddenImport`, `forbiddenPattern`, `requiredFile` or `maxFileLines` |
| `message`        | yes      | Issue message for each violation                                        |
| `severity`       | no       | `critical`, `high`, `medium` (default), `low` or `info`                 |
| `recommendation` | no       | How to fix a violation; shown with the issue                            |

`forbiddenImport`, `forbiddenPattern` and `maxFileLines` also accept a file scope:

| Field     | Description                                                                                                 |
| --------- | ----------------------------------------------------------------------------------------------------------- |
| `files`   | Globs of the files the rule applies to. Default: all source files (tests, vendor and build output excluded) |
| `exclude` | Globs of files to skip, even when `files` matches them                                                      |

Globs are relative to the project root and support `**` (across directories), `*` (within one
directory), `?` and `{a,b}`. A single glob may be given as a string instead of an array.

## Rule types

### `forbiddenImport`

| Field     | Description                                                                   |
| --------- | ----------------------------------------------------------------------------- |
| `imports` | Modules that may not be imported, as globs or package names (string or array) |

Each pattern is matched against the import specifier as written (`lodash`, `@/internal/*`) and,
for imports of project files, against the resolved path (`src/legacy/**`), so relative and
aliased imports of the same file are both caught. A package name without glob characters also
forbids its subpaths: `lodash` matches `lodash/fp` but not `lodash-es`.

The rule uses the shared project graph, so it covers `import … from` and `export … from`
declarations in `.ts`, `.tsx`, `.js`, `.jsx`, `.mjs` and `.cjs` source files (not test files,
`require()` calls or dynamic `import()`).

### `forbiddenPattern`

| Field     | Description                                                                 |
| --------- | --------------------------------------------------------------------------- |
| `pattern` | JavaScript regular expression, matched against each line                    |
| `flags`   | Optional flags: any of `i`, `m`, `s`, `u` and `v` (`g`/`y` are not allowed) |

Every matching line becomes an issue with the line number and a snippet. Remember to escape
backslashes in JSON (`"console\\.log\\("`). With an explicit `files` scope the rule may also
inspect non-source files such as Markdown or YAML.

### `requiredFile`

| Field  | Description                                                                 |
| ------ | --------------------------------------------------------------------------- |
| `path` | A path relative to the project root, or a glob at least one file must match |

`".github/CODEOWNERS"` requires that exact file; `"docs/adr/*.md"` requires at least one
architecture decision record. The check looks at the files on disk (outside `node_modules` and
`.git`), not just the files selected for analysis, so it behaves the same in the pre-commit fast
mode, where only staged files are audited.

### `maxFileLines`

| Field      | Description                                     |
| ---------- | ----------------------------------------------- |
| `maxLines` | Maximum number of lines per file in scope (≥ 1) |

## Behaviour

- **Scoring.** Each violation deducts points by severity (critical 20, high 10, medium 5, low
  2, info 0) from 100. Without any `customRules` the aspect scores 100 and reports nothing.
- **Validation.** Invalid rules (missing fields, an unknown type or severity, a regular
  expression that does not compile) and rules with a duplicate `id` are skipped with a warning
  when the config is loaded; the remaining rules still run.
- **PR mode.** `forbiddenImport`, `forbiddenPattern` and `maxFileLines` only inspect the
  changed files (imports of unchanged files are still resolved). `requiredFile` always checks
  the whole project; a required file the PR deletes or renames away is reported as introduced
  by the PR, so diff-aware mode keeps it at full severity, while a file that was already
  missing counts as a pre-existing finding.
- **No result cache.** `requiredFile` looks at files on disk (also build output or gitignored
  files), which the result cache does not track, so this aspect always re-runs.
- **Noise cap.** At most 50 issues are listed per rule; the rest are counted in one extra
  `info` issue.
- **Shared policies.** `customRules` is an array, so a repository that sets it replaces the
  rules inherited through [`extends`](./policy-as-code) instead of adding to them.
- **Trust.** In `review-pr` the configuration comes from the checked-out pull request; a
  pathological regular expression can slow the audit down, just like a plugin could.
