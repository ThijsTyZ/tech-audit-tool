# Scoring

## Aspect scores

Every [aspect](../aspects/) returns a score from 0 to 100, a summary and a list of issues. Each
issue has a severity — `critical`, `high`, `medium`, `low` or `info` — and optionally a
confidence of `low`, `medium` or `high` (issues without one count as `medium`).

An aspect that exceeds its timeout scores `0` and reports a `critical` "Aspect execution timed
out" issue. Raise the limit with `aspectTimeouts` when that happens on a large codebase.

## Overall score

The overall score is the weighted mean of all aspect scores that ran. An aspect's weight is:

1. its `aspectWeights` entry, when set;
2. otherwise its category's `weights` entry (from the config or the [profile](./configuration#profiles));
3. otherwise the default category weight shown on each aspect page.

| Category   | Default weight |
| ---------- | -------------- |
| Security   | 2              |
| Privacy    | 2              |
| Vibe Check | 1.5            |
| All others | 1              |

Aspects that were selected but could not run — the Docker-based aspects when Docker is not
installed or not running — are listed under "Skipped Aspects" in the report (and in
`skippedAspects` of the JSON result) with the reason. The inline PR comment formats post the
same list as one summary comment, also when there are no issues to post (once per distinct set,
so a rerun does not repeat it). They are not part of the overall score, so
a missing prerequisite does not lower it.

Aspects that threw an error or timed out are listed under "Failed Aspects" (`failedAspects` in the
JSON result) and are left out of the overall score in the same way: a slow AI provider or a crashed
tool is not a finding about the code. An AI aspect is retried once before it counts as failed.

When `securityScoreCap` is set (the `production` and `enterprise` profiles do this), a
`critical` issue from any security aspect caps the overall score at that value. A failed security
aspect, or an issue about the tooling of an aspect, does not trigger the cap.

## Gates

- `--fail-under <score>` and `thresholds.overall` fail below an overall score.
- `gate.onAspectFailure` (`fail`, `warn` or `ignore`) decides what happens when an aspect threw or
  timed out. `fail` exits with code 3 and names the aspect. Unset, a failed security aspect fails
  the run and any other failed aspect is a warning.
- `thresholds.critical` fails when a category score is below its threshold.
- In PR mode, `gate.budget` fails when the new quality debt — a weighted sum of in-diff issues
  by severity and confidence — exceeds the budget.

Suppressing issues through a baseline, recorded false positives or `gate.minConfidence` hides
them from the report and the gate, but does **not** recalculate scores: scores reflect overall
code quality, not the number of visible issues.

## PR mode

In PR mode, issues on lines the pull request did not change are removed by default
(`diffAware.mode: suppress`), so the gate focuses on what the pull request introduces. Use
`--diff-aware demote` (or `"diffAware": { "mode": "demote" }`) to keep them, lowered one
severity step, or `off` to report every issue at its original severity.
