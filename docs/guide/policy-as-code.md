# Policy as code

Define a quality policy once and inherit it in every repository with `extends`. A repository's
own `.techauditrc.json` always wins on any key it sets.

```json
{
  "extends": "@acme/tech-audit-policy",
  "thresholds": { "overall": 75 }
}
```

## Resolving `extends`

Each entry is resolved as, in order:

- a path relative to the config file — `"./policies/org.json"`, `"../shared/base.json"`;
- an absolute path;
- an npm package specifier — `"@acme/tech-audit-policy"` resolves to
  `node_modules/@acme/tech-audit-policy/.techauditrc.json`, so an organization can publish and
  version its policy as a package.

Use an array to layer policies. Later entries override earlier ones, and the repository's own
keys override them all:

```json
{
  "extends": ["@acme/tech-audit-policy", "./team-overrides.json"]
}
```

## Merge rules

- Nested objects (`thresholds`, `weights`, `gate`, …) are merged key by key, so a repository can
  raise `thresholds.overall` without discarding the organization's `thresholds.critical`.
- Arrays and scalars are replaced wholesale.
- A shared policy may itself use `extends`; circular references are detected and ignored with a
  warning.
- A `profile` set in a shared policy still applies after merging and fills in any defaults the
  merged config leaves unset.

## Publishing an organization policy

```text
@acme/tech-audit-policy/
├── package.json
└── .techauditrc.json
```

```json
{
  "profile": "production",
  "thresholds": { "critical": { "security": 70 } },
  "aspects": { "disabled": ["mutation-testing"] },
  "gate": { "minConfidence": "medium" }
}
```

Install it as a dev dependency in each repository and reference it from `extends`. See the
[configuration reference](./configuration) for every key a policy can set.
