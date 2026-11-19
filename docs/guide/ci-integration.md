# CI integration

`tech-audit init --ci-platform <platform>` writes a ready-to-use configuration for each platform
below. The jobs install dependencies with the package manager of your lockfile first, so the
license and vulnerability checks have `node_modules` to inspect.

AI is optional everywhere: add `ANTHROPIC_API_KEY` (or another [provider key](./ai-providers))
as a CI secret to enable the AI-assisted aspects.

## GitHub Actions

Use the packaged action. It reviews the pull request, posts a `tech-audit` commit status and can
write a score badge:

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
      - uses: ThijsTyZ/tech-audit-tool@v1.8.2 # x-release-please-version
        with:
          pr-url: ${{ github.event.pull_request.html_url }}
          fail-under: '70'
          anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          badge-output: 'tech-audit-badge.json'
```

Pin the action to a release tag or commit SHA: the action builds and runs the code at that ref
(cached between runs), so results stay reproducible and an update only arrives when you change the
pin. The `version` output reports the tech-audit version that ran.

Use the `pull_request` trigger. Do **not** use `pull_request_target` with a checkout of the PR
head: that runs the PR's code with the base repository's secrets and a write token. See the
[trust model](./trust-model.md).

A pull request is diffed against the merge-base of its base and head. When the checkout is too
shallow to contain that commit, the report shows a warning and the diff is taken against the tip
of the base branch instead; set `fetch-depth: 0` on `actions/checkout` to avoid that.

Add `tech-audit` to the required status checks of your branch protection rule so pull requests
below the `fail-under` threshold cannot be merged. The full list of inputs is in the
[README](https://github.com/ThijsTyZ/tech-audit-tool#github-action).

## GitLab CI

```yaml
tech-audit:
  image: node:22
  variables:
    # Docker-in-Docker cannot bind-mount the job's checkout, so skip the Docker-based aspects.
    DISABLED_ASPECTS: <ids of the aspects that require Docker>
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  script:
    - npm ci
    - npx tech-audit --ci --fail-under 70 .
```

[PR review mode](https://github.com/ThijsTyZ/tech-audit-tool#review-by-gitlab-mr-url) posts
discussions and a pipeline status on the merge request with `--gitlab-token`, `GITLAB_TOKEN` or
the job's `CI_JOB_TOKEN`.

`tech-audit init --ci-platform gitlab` fills in `DISABLED_ASPECTS` with the aspects that
[require Docker](../aspects/).

## Bitbucket Pipelines

```yaml
image: node:22

pipelines:
  pull-requests:
    '**':
      - step:
          name: Tech Audit
          # The Docker-based aspects need the Docker service.
          services:
            - docker
          script:
            - npm ci
            - npx tech-audit --ci --fail-under 70 .
```

PR review mode posts inline comments, summary comments and a build status when it gets
`--bitbucket-token` / `BITBUCKET_TOKEN`, or `BITBUCKET_EMAIL` + `BITBUCKET_API_TOKEN`.

## Azure Pipelines

```yaml
trigger: none

pr:
  branches:
    include:
      - '*'

pool:
  vmImage: ubuntu-latest

steps:
  - task: NodeTool@0
    inputs:
      versionSpec: '22.x'
  - script: npm ci
    displayName: Install dependencies
  - script: npx tech-audit --ci --fail-under 70 .
    displayName: Tech Audit
```

Azure Repos ignores the YAML `pr` trigger: add a build validation branch policy that runs the
pipeline. PR review mode posts comment threads and a PR status with `--azure-token`,
`AZURE_DEVOPS_TOKEN` or the pipeline's `SYSTEM_ACCESSTOKEN`.

## Gating options

| Option                 | Effect                                                                        |
| ---------------------- | ----------------------------------------------------------------------------- |
| `--fail-under <score>` | Fail below an overall score                                                   |
| `thresholds.critical`  | Fail when a category score drops below its threshold                          |
| `gate.budget`          | Allow a PR a bounded amount of new quality debt instead of a hard score       |
| `gate.minConfidence`   | Ignore findings below a confidence level                                      |
| `gate.onAspectFailure` | `fail` (exit code 3), `warn` or `ignore` when an aspect threw or timed out    |
| `diffAware.mode`       | `suppress` (PR-mode default), `demote` or `off` for issues on untouched lines |
| `--set-commit-status`  | Post a real commit status so the result can be a required check               |
| `--baseline <path>`    | Suppress issues recorded in a baseline when adopting the tool on old code     |

See the [configuration reference](./configuration) for the config keys.
