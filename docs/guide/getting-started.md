# Getting started

## Install

Clone the repository and build it, then link the `tech-audit` command globally:

```bash
git clone https://github.com/ThijsTyZ/tech-audit-tool.git
cd tech-audit-tool
npm install
npm run build
npm link
```

## Set up a project

`tech-audit init` detects the project setup, suggests an audit profile and writes the files
needed to gate pull requests:

```bash
tech-audit init         # interactive: confirm profile, CI gate, CI platform and hook
tech-audit init --yes   # accept the detected defaults without prompting
```

It writes a `.techauditrc.json` with the suggested [profile](./configuration#profiles), a CI
configuration for your platform (see [CI integration](./ci-integration)) and, inside a git
repository, a pre-commit hook. Existing files are never overwritten unless you pass `--force`.

## Run an audit

```bash
tech-audit .
```

The interactive run asks for the report format, the [aspects](../aspects/) to run and the AI
provider. Reports are written to `audit-reports/<project-name>/`.

For scripts and CI, skip every prompt:

```bash
tech-audit --ci --all-aspects --report json --fail-under 70 .
```

- `--ci` / `--non-interactive` — use defaults for anything not passed as a flag
- `--all-aspects` — run every available aspect
- `--fail-under <score>` — exit with code `1` when the overall score is below the threshold

## Review a pull request

```bash
npm run review-pr -- https://github.com/owner/repo/pull/123
```

PR review mode only runs the aspects that are relevant to changed files and, by default, only
reports findings on the lines the pull request changed. See [CI integration](./ci-integration)
for posting results back to your platform.

## Next steps

- [Configuration reference](./configuration) — `.techauditrc.json`
- [AI providers](./ai-providers) — enable AI-assisted analysis
- [Scoring](./scoring) — how aspect scores become an overall score
