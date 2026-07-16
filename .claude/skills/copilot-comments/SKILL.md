---
name: copilot-comments
description: Handle Copilot review comments on a PR — verify each comment, fix the valid ones, and always reply per comment explaining what was done or why the comment is incorrect. Use when the user asks to process/address Copilot comments or types /copilot-comments [pr-number].
---

# Handle Copilot review comments on a PR

Core rule: **every Copilot comment gets an in-thread reply**. The reply states
whether the point was valid, what was changed (with commit hash), or — when the
comment is wrong — why, backed by evidence from the code. Never fix silently, and
never reply without having verified the claim yourself.

## 1. Locate the PR and its comments

- PR number: from the argument; otherwise the PR of the current branch:
  `gh pr view --json number,headRefName`.
- Check out the PR's head branch and pull the latest changes.
- Fetch the inline review comments:

  ```bash
  gh api repos/{owner}/{repo}/pulls/<pr>/comments --paginate \
    --jq '.[] | {id, in_reply_to_id, author: .user.login, path, line, body}'
  ```

- Keep comments whose author is Copilot (`Copilot` or
  `copilot-pull-request-reviewer[bot]`). The review _summary_ (the overview body)
  needs no reply; only inline comments do.
- Skip comments that were already handled: a comment is handled when another
  comment's `in_reply_to_id` points to its `id`.
- If there are no unhandled Copilot comments, say so and stop.

## 2. Verify each comment before acting

For each remaining comment:

- Read the referenced file and line plus enough surrounding code to judge the claim.
- If the comment references other code (a helper, a caller, a config), read that
  too — Copilot sometimes misreads what a function actually does, and sometimes
  correctly spots a cross-file issue the diff alone doesn't show.
- Classify the comment:
  - **valid** — a real defect or worthwhile improvement;
  - **partially valid** — the observation is right but the suggested fix is wrong,
    or only part of the claim holds;
  - **incorrect** — it misreads the code, contradicts project conventions
    (`CLAUDE.md`/`CODING_STANDARDS.md`), or describes a scenario that cannot occur.

## 3. Fix the valid ones

- Apply fixes following `CLAUDE.md` / `CODING_STANDARDS.md`.
- If a comment exposes the same latent problem elsewhere (e.g. in a shared helper
  or a sibling aspect), fix it at the source rather than only at the flagged line.
- Quality gate before committing: `npx prettier --write` on touched files,
  `npm run lint` (0 errors), `npm run type-check`, `npm run test`.
- Commit on the PR branch (`fix: address Copilot review feedback ...`, ending with
  the project's `Co-Authored-By` footer) and push. Note the commit hash — the
  replies reference it.

## 4. Reply to every comment (mandatory)

Reply in-thread, per comment:

```bash
gh api repos/{owner}/{repo}/pulls/<pr>/comments/<comment_id>/replies -f body='...'
```

Reply content per classification:

- **Fixed**: what was changed and how, referencing the commit — e.g.
  `Fixed in <hash>: <short explanation of the change>.`
- **Incorrect**: state clearly that the comment does not apply and why, citing the
  code (file/line, actual behavior, or convention) that disproves it. Be factual
  and specific, not defensive — e.g.
  `Not applied: <claim> doesn't hold here because <evidence>.`
- **Partially valid / won't fix**: what was done, what was deliberately not done,
  and why (project convention, out of scope for this PR — name the follow-up issue
  if one exists).

Do not resolve a thread without a reply; the reply is the audit trail.

## 5. Wrap up

Summarize for the user: how many comments were handled, which were fixed vs.
rebutted (with one line of reasoning each), the commit hash(es) pushed, and
anything deferred to a follow-up issue.
