---
name: next-issue
description: Pick up the next GitHub issue according to the ordered roadmap in meta-issue #136. Use when the user types /next-issue or asks to pick up the next (roadmap) issue.
---

# Pick up the next GitHub issue

Work through this workflow end-to-end: select the next issue from the roadmap,
implement it, verify it, and open a PR. Announce the chosen issue and a short plan
before writing code.

## Phases

The execution order in #136 is grouped into Steps. Steps 1–5 (Phases 1–4) are done.
Steps 6–12 form **Phase 5 — Foundation, reach & platform** (milestone of the same
name): foundation & maintainability, distribution, extensibility, AI quality/cost &
performance, new aspects, reach, and insight & reporting. The workflow below is the
same for every Step; only the issue type changes how you implement (see section 2).

## 1. Select the next issue

1. Run `gh issue view 136` and locate the **"Execution order (canonical)"** section.
2. Walk the numbered checklist **top-to-bottom** across all Steps. The candidate is
   the first item that is:
   - unchecked (`- [ ]` / `N. [ ]`) in the list;
   - still open — verify with `gh issue view <n> --json state,labels`;
   - not already claimed — no open PR closes it:
     `gh pr list --state open --search '"Closes #<n>" in:body'`
     (PRs from this workflow always contain `Closes #<n>`; scan the result list
     for false matches before skipping an item);
   - not blocked — if the list annotation or the issue's **Dependencies** section
     says "after #x", "depends on #x", or "requires #x" and issue #x is not closed
     yet, skip it;
   - not marked **🙋** and not labelled `needs-decision`. These need an owner decision
     or a secret/account (license, npm token, GHCR, Marketplace publisher). Do not
     pick them up automatically: tell the user what has to be decided or set up
     (quote the 🙋 line from the issue) and ask with AskUserQuestion whether to
     proceed with it now (after they decided) or skip to the next item.
3. If an item is skipped, briefly say why and move to the next one.
4. Report the chosen issue (number + title + labels) and a 2–4 line plan before
   starting.

## 2. Implement

- Read the issue in full: `gh issue view <n>` (Goal, Approach, Acceptance criteria,
  Dependencies).
- Follow `CLAUDE.md` and `CODING_STANDARDS.md` strictly (ultra-strict TS/ESLint;
  `Array<T>`, `ReadonlyArray<T>`, explicit return types, no abbreviations).
- Reuse existing patterns and utilities named in the issue instead of building new ones.
- Update docs (README flags/config, aspect list) in the same change as the feature.

Type-specific guidance (by label):

- **`new-aspect`** — follow the "How a new aspect is added" reference in #136:
  1. `src/aspects/<category>/<NameAspect>.ts` implementing `AuditAspect`;
  2. register in `src/config/aspects.ts` (category, `isPullRequestRelevant`,
     `relevance(profile)`, etc.);
  3. co-located Vitest test with a "bad" fixture (proves detection) and a "clean"
     fixture (guards against false positives);
  4. add the aspect to the README list **and bump the aspect count** in the README
     intro.
     Reuse Docker tooling, AI degradation via `parseAiResponse`, and
     `hasPullRequestDependencyChanges()` for PR-mode skips.
- **`maintenance`** (refactors, tests, tooling) — no behavior change unless the issue
  says otherwise. Existing tests and snapshots must pass **unchanged**; public exports
  from `src/index.ts` stay stable. Split large refactors (e.g. moving code out of
  `src/bin/shared.ts`) into small commits, one module per commit.
- **`platform` with external publication** (npm, GHCR, VS Code Marketplace/Open VSX,
  GitHub Pages) — only add workflow/config files. **Never publish, create releases,
  push images, or create/modify repository secrets yourself.** List the secrets and
  manual steps the owner must perform in the PR body.
- **New binaries / servers** (MCP server, dashboard, new subcommands) — follow the
  pattern of `src/bin/benchmarkServer.ts` and `src/bin/query.ts`; add the `bin` entry
  and `dev:`/run scripts to `package.json`, and document usage in the README.
- **AI prompt changes** — once the evaluation corpus exists (`npm run eval`), run it
  before and after the change and put the per-aspect precision/recall delta in the
  PR body.

## 3. Verify

Run and require all of these to pass before committing:

```bash
npx prettier --write <touched files>
npm run format:check
npm run lint          # 0 errors required (existing warnings are pre-existing)
npm run type-check
npm run test
npm run build
```

Also run `npm run extension:compile` when `extension/` changed, and `npm run eval`
when it exists and the change touches aspects or AI prompts.

## 4. Deliver

1. Branch from **fresh** `main` — never from a previous, unmerged feature branch:
   `git checkout main && git pull`, then create the branch. Prefix by type:
   `feat/<slug>` for `new-aspect`/`platform`/`analysis`/`vision`, `refactor/<slug>` or
   `chore/<slug>` for `maintenance`, `fix/<slug>` for bugs.
2. Commit referencing the issue; end the message with the project's
   `Co-Authored-By` footer.
3. Push and open a PR with `gh pr create`; the body must contain `Closes #<n>` and
   tick off the issue's acceptance criteria.
4. Afterwards, watch for Copilot review comments and handle them via the
   `/copilot-comments` skill (verify each comment, fix valid ones, and always
   reply in-thread explaining what was done or why the comment is incorrect).

## 5. Wrap up

- When the PR is merged, tick the item's checkbox in the execution order in #136
  (edit the body: `N. [ ] #<n>` → `N. [x] #<n>`).
- If that completes a whole Step, say so and name the next Step.
- If no unchecked items remain in #136, report that the roadmap is finished and
  suggest a new brainstorm to define the next phase.
- Summarize: which issue was done, the PR link, and what the next item in the list
  will be (mention when it is 🙋 / `needs-decision`).
