# Roadmap

> **📌 The canonical, ordered todo list lives in GitHub meta-issue
> [#136 — Meta: roadmap & ordered todo list (gatekeeper-first)](https://github.com/ThijsTyZ/tech-audit-tool/issues/136).**
>
> This file is intentionally just a pointer: the list in #136 is the single source of
> truth, so it is never duplicated here where it would go stale.

## How the ordering works

Issue #136 contains an **Execution order** section: a numbered checklist of all open
roadmap issues, ordered by product priority (gatekeeper-first), dependencies, and
value/effort. The rule is simple:

**Work top-to-bottom. Pick the first item that is unchecked, still open, unblocked
(no "after #x" annotation pointing to an open issue), and not already claimed by an
open PR.**

The order is grouped into steps:

| Step | Theme                                 | Milestone                              |
| ---- | ------------------------------------- | -------------------------------------- |
| 1    | Gatekeeper core: credible & adoptable | Phase 1 — Gatekeeper core              |
| 2    | Trust & analysis quality              | Phase 2 — Analysis quality             |
| 3    | Gatekeeper aspects                    | Phase 3 — New measurement dimensions   |
| 4    | Remaining new aspects                 | Phase 3 — New measurement dimensions   |
| 5    | Platform & vision (XL bets last)      | Phase 4 — Platform & vision            |
| 6    | Foundation & maintainability          | Phase 5 — Foundation, reach & platform |
| 7    | Distribution & adoption               | Phase 5 — Foundation, reach & platform |
| 8    | Extensibility                         | Phase 5 — Foundation, reach & platform |
| 9    | Review findings: correctness & gate   | Phase 5 — Foundation, reach & platform |
| 10   | AI quality, cost & performance        | Phase 5 — Foundation, reach & platform |
| 11   | New aspects                           | Phase 5 — Foundation, reach & platform |
| 12   | Reach: more languages & platforms     | Phase 5 — Foundation, reach & platform |
| 13   | Insight & reporting                   | Phase 5 — Foundation, reach & platform |

Milestones follow the phases, but where they differ the execution order in #136 is
leading. Steps 1–5 are done; Phase 5 (Steps 6–13) is the current roadmap.

Items marked **🙋** in #136 (label `needs-decision`) need an owner decision or a
secret/account (license choice, npm token, GHCR, Marketplace publisher) before they can
be implemented. They are never picked up automatically.

## Picking up the next issue

Use the `/next-issue` skill (see `.claude/skills/next-issue/SKILL.md`): it reads the
execution order from #136, picks the next eligible issue, implements it following the
project conventions, and opens a PR that closes the issue.

## Quality gate

Every PR must pass `npm run lint` (0 errors), `npm run type-check`, `npm run test`,
and `npm run build` — see `CLAUDE.md` and `CODING_STANDARDS.md`.
