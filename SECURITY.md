# Security Policy

## Supported Versions

Only the latest release on `main` receives security fixes.

## Reporting a Vulnerability

Please **do not** report security vulnerabilities through public GitHub issues.

Instead, report them privately using one of the following channels:

1. **GitHub Private Vulnerability Reporting** — use the **Security → Advisories → Report a vulnerability** button on this repository.
2. **Email** — send details to `github@tyz.nl` with the subject `[tech-audit-tool] Security report`.

Please include a clear description of the issue, reproduction steps (or a minimal PoC), and the affected version or commit.

This is a solo-maintained project, so responses are best-effort, but security reports are prioritized and acknowledged as quickly as possible.

## Security Model

Because `tech-audit-tool` inspects untrusted codebases and pull requests, its threat boundaries — including subprocess environment isolation, fork PR tooling restrictions, merge-base gate config loading, and prompt-injection hardening — are documented in [the Trust Model guide](./docs/guide/trust-model.md). Reports about bypassing any of those guarantees are especially welcome.
