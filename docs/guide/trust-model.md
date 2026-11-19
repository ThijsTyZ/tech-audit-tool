# Trust model

tech-audit is a quality gate. A gate is only worth something when the change it judges cannot
also decide how it is judged. This page lists what a run trusts, what it reads from where, and
which code runs on the machine that runs the audit.

## Full audits (`tech-audit`, `runAudit`)

A full audit trusts the working tree. `.techauditrc.json`, its `extends` policies, the baseline,
the false-positive file and the configured plugins are all read from the directory you audit.
Run it on code you trust, or without secrets in the environment.

## PR reviews (`review-pr`)

A PR review audits code that is not trusted yet: the PR's head. Its inputs are split:

| Input                                                    | Read from                                 | Why                                              |
| -------------------------------------------------------- | ----------------------------------------- | ------------------------------------------------ |
| Source files that are audited                            | PR head                                   | That is what is being judged                     |
| `.techauditrc.json` and relative `extends` policies      | **Merge-base** of base and head           | The PR cannot loosen its own gate                |
| Baseline (`.techauditrc.baseline.json`)                  | **Merge-base**                            | The PR cannot baseline its own new issues        |
| False-positive file (`.techauditrc.falsepositives.json`) | **Merge-base**, plus marks made on the PR | The PR cannot mark its own issues as false       |
| `extends` packages under `node_modules`                  | Disk, or the merge-base when tracked      | A committed package could be changed by the PR   |
| Plugins                                                  | Not loaded, unless `--allow-plugins`      | Plugin code runs with the reviewer's credentials |

### Configuration from the base

The configuration is read with `git show <merge-base>:<path>`, so a PR that raises
`gate.budget`, adds `ignore` globs, disables aspects or lowers weights is still gated by the
configuration it started from. Its changes take effect once it is merged, after review.
Symlinks are followed inside the merge-base, so a PR cannot repoint a link either. An `extends`
package under `node_modules` is read from disk when it was installed, and from the merge-base
when the repository tracks it, because a tracked package is part of the PR's diff.

The [`gate-config-changes`](/aspects/gate-config-changes) aspect flags every PR that changes
`.techauditrc.json`, the baseline, the false-positive file or a local plugin, so reviewers see a
change to the gate as such instead of in the diff of a dotfile.

`--config-from-head` reads the configuration from the PR head again. Use it only where every PR
author is trusted to change the gate, for example a repository without outside contributors.

When the base ref does not resolve, the run warns and falls back to the PR head. Fetch the base
branch (`fetch-depth: 0` in `actions/checkout`) so this does not happen in CI.

### False-positive marks made on the PR

A reply `/tech-audit false-positive: <reason>` or a 👎 on a review comment is recorded in the
false-positive file of the working tree and applied to the current run as well, next to the
entries from the base. The recorded file is part of the PR's diff, so the marks are reviewed
before they are merged.

### Plugins

A plugin is JavaScript that runs inside the audit process, with every token and AI key in its
environment. In a PR review the plugin's file, or the checkout of a fork, can be changed by the
PR. Plugins are therefore not loaded in a PR review unless `--allow-plugins` is passed; the run
prints which plugins it skipped or loaded. The plugin list comes from the base configuration,
so a PR cannot add a plugin and have it run, not even with `--allow-plugins` combined with
`--config-from-head`. Pass the flag only
when the PR's code is trusted, for example in an internal repository without forks.

## Tools the audit runs

Some aspects run tools: jscpd from tech-audit's own installation, and the project's own
TypeScript compiler and ESLint from its `node_modules`. The project's tools load the project's
configuration (`tsconfig.json`, `eslint.config.*`) and ESLint plugins, which is code from the
checkout.

- **No secrets in their environment.** Every command that runs in the audited project gets an
  allowlist (`PATH`, `HOME`, `CI`, locale, proxy and package-manager settings) instead of the
  tool's environment. AI keys, platform tokens and webhook URLs stay in tech-audit's own
  process; names containing `token`, `auth`, `secret`, `password` or `key` are never passed, nor
  URL values with credentials (`http://user:password@proxy:8080`).
  `TECH_AUDIT_PASS_ENV` lists extra names to pass, for example `NPM_TOKEN` for a private
  registry. Files the reviewer's account can read (such as `~/.npmrc`) are still readable.
- **No install scripts.** `--install-deps` installs without lifecycle scripts, pnpm hooks or a
  yarn release committed to the repository. `--allow-install-scripts` opts back in.
- **No fork code on the host.** For a fork PR in a remote review, the aspects that run the
  project's own code on the host (ESLint, TypeScript, `npm-audit`, `dependency-hygiene`) are skipped and reported as
  skipped. `--allow-fork-tooling` runs them. Docker-based aspects run in a container without
  the tool's environment.

In CI, use the `pull_request` trigger. `pull_request_target` with a checkout of the PR head runs
the PR's code with the base repository's secrets; don't combine them. For an untrusted PR that
you review some other way, use an isolated runner without secrets.
