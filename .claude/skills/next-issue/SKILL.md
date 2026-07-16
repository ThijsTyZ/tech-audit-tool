---
name: next-issue
description: Pick up the next GitHub issue according to the ordered roadmap in meta-issue #136. Use when the user types /next-issue or asks to pick up the next (roadmap) issue.
---

# Pick up the next GitHub issue

Work through this workflow end-to-end: select the next issue from the roadmap,
implement it, verify it, and open a PR. Announce the chosen issue and a short plan
before writing code.

## 1. Select the next issue

1. Run `gh issue view 136` and locate the **"Execution order (canonical)"** section.
2. Walk the numbered checklist **top-to-bottom**. The candidate is the first item
   that is:
   - unchecked (`- [ ]`) in the list;
   - still open — verify with `gh issue view <n> --json state`;
   - not already claimed — no open PR closes it:
     `gh pr list --state open --search '"Closes #<n>" in:body'`
     (PRs from this workflow always contain `Closes #<n>`; scan the result list
     for false matches before skipping an item);
   - not blocked — if the list annotation says "after #x", "depends on #x", or
     "requires #x" and issue/PR #x is not done yet, skip it.
3. If an item is skipped, briefly say why and move to the next one.
4. Report the chosen issue (number + title) and a 2–4 line plan before starting.

## 2. Implement

- Read the issue in full: `gh issue view <n>` (goal, checklist, acceptance criteria,
  implementation notes).
- For `new-aspect` issues, follow the "How a new aspect is added" reference in #136:
  1. `src/aspects/<category>/<NameAspect>.ts` implementing `AuditAspect`;
  2. register in `src/config/aspects.ts` (category, `isPullRequestRelevant`,
     `relevance(profile)`, etc.);
  3. co-located Vitest test with a "bad" fixture (proves detection) and a "clean"
     fixture (guards against false positives);
  4. add the aspect to the README list **and bump the aspect count** in the README
     intro.
- Reuse existing patterns (Docker tooling, AI degradation via `parseAiResponse`,
  `hasPullRequestDependencyChanges()` for PR-mode skips) instead of building new ones.
- Follow `CLAUDE.md` and `CODING_STANDARDS.md` strictly (ultra-strict TS/ESLint;
  `Array<T>`, `ReadonlyArray<T>`, explicit return types, no abbreviations).
- Update docs (README flags/config) in the same change as the feature.

## 3. Verify

Run and require all of these to pass before committing:

```bash
npx prettier --write <touched files>
npm run lint          # 0 errors required (existing warnings are pre-existing)
npm run type-check
npm run test
npm run build
```

## 4. Deliver

1. Branch from up-to-date `main`: `feat/<kebab-case-slug>`.
2. Commit referencing the issue; end the message with the project's
   `Co-Authored-By` footer.
3. Push and open a PR with `gh pr create`; the body must contain `Closes #<n>` and
   tick off the issue's acceptance criteria.
4. Afterwards, watch for Copilot review comments and handle them via the
   `/copilot-comments` skill (verify each comment, fix valid ones, and always
   reply in-thread explaining what was done or why the comment is incorrect).

## 5. Wrap up

- When the PR is merged, tick the item's checkbox in the execution order in #136
  (edit the body: `- [ ] #<n>` → `- [x] #<n>`).
- Summarize: which issue was done, the PR link, and what the next item in the list
  will be.
