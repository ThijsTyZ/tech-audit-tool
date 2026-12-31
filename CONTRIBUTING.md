# Contributing

Contributions, bug reports, and ideas are welcome.

> **Note on maintenance:** `tech-audit-tool` is built and maintained by one developer alongside client work. Issues and pull requests are reviewed on a best-effort basis, with no response-time SLA. For larger features or new audit aspects, please open an issue to discuss the approach before investing time in a PR.

## Getting Started

Prerequisites: Node.js `^20.19.0 || >=22.12.0` and npm.

```bash
git clone https://github.com/ThijsTyZ/tech-audit-tool.git
cd tech-audit-tool
npm install
npm run build
```

See [ROADMAP.md](./ROADMAP.md) for current priorities and [CLAUDE.md](./CLAUDE.md) for an overview of the architecture.

## Coding Standards

This repository enforces strict TypeScript and ESLint rules (zero `any`, explicit return types, `Array<T>` / `ReadonlyArray<T>`, named exports only). Read [CODING_STANDARDS.md](./CODING_STANDARDS.md) before writing code.

## Before Opening a Pull Request

Every PR must pass the full local verification suite:

```bash
npm run format:check
npm run lint
npm run type-check
npm test
npm run build
npm run eval
```

Guidelines:

- **Tests:** Every aspect in `src/aspects/**` needs a co-located `*.test.ts` covering both positive detection ("bad" fixture) and false-positive prevention ("clean" fixture).
- **Eval fixtures:** PR-relevant static aspects that can run in the eval corpus require a fixture under `eval/fixtures/` (enforced by CI).
- **AI prompts:** Changes to prompts in `src/prompts/` require bumping the version/fingerprint in `src/prompts/promptVersions.ts`.
- **Commits & PR titles:** Use [Conventional Commits](https://www.conventionalcommits.org/) (`feat:`, `fix:`, `docs:`, `refactor:`, `chore:`), as `release-please` derives releases and `CHANGELOG.md` from merged PR titles.
- **Documentation:** If you add or update an aspect, keep `README.md` in sync with `src/config/aspects.ts` (verified by `src/config/aspectRegistry.consistency.test.ts`).

## Security Issues

For security vulnerabilities, please follow [SECURITY.md](./SECURITY.md) instead of opening a public issue.
