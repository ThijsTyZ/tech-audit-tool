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

A budget violation or a regression is reported as a `high` issue and lowers the aspect score,
so it fails the gate through `--fail-under` or a category threshold like any other finding.
In PR mode the baseline is never written — it must describe the base branch, not the PR
branch — so a missing baseline is reported as `info` and `--update-bundle-baseline` is
ignored there. When no build output is present (the usual case
in CI without a build step) the aspect skips with an `info` note instead of failing.
