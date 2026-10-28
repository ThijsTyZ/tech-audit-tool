## Budgets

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

Patterns support `*` (within a path segment), `**` (across segments) and `?`. Because build
tools put a content hash in asset names, patterns usually look like `**/index-*.js`.

## Baseline workflow

The first local run records the current sizes as the baseline; commit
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
