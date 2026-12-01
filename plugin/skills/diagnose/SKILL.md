---
name: diagnose
description: Squadrant itself misbehaves (a squadrant or squadrantd command crashes through dist/ or packages/, the daemon or a socket dies, delivery is stuck, a lifecycle signal never fired). Diagnose it, find the root cause, check for a duplicate issue and a parent epic, file or update the issue, fix it through a PR, verify the fix safely, and heal. Use when the user types /squadrant:diagnose, when a squadrant fault blocks work (esp. an unattended autopilot run), or when asked to investigate a squadrant bug.
---

# diagnose: squadrant broke, find out why, fix it, heal

Order matters: **rule out noise, collect evidence, dedupe, find the root cause, file, fix, verify by blast radius, promote, confirm.** Do not skip to the fix. Do not file twice.

Interactive session: stop and ask the operator at the marked points. **Unattended** (autopilot, no operator): decide yourself, stay inside the limits at the end, and record everything.

## 1. Is it a squadrant defect at all?

Stop here (do nothing, no issue) for: transient model infra (`API Error: 529`, `Overloaded`, `429`, `retrying 7/10`, `retries exhausted`), network or DNS/TLS to the model API, user/config errors (bad project name, a token the user must set, not a git repo), an expected failure (a red TDD test, a lint or type error in the *target* repo), known flakiness (relay-proxy tests: baseline 3 fails). Ambiguous: do not file.

## 2. Evidence (redacted)

Collect, once, into a scratch file (never into the repo):

- `squadrant --version`, node, OS; which build runs (`which squadrant`, daemon pid and path from `squadrant heal status`).
- The failing command, exit code, and the banner plus top few stack frames.
- `squadrant doctor`, `squadrant heal status` (dry run, prints the exact heal command per unhealthy part), `squadrant status --detailed`.
- The last ~100 lines of `squadrantd.log` around the failure (`<stateRoot>/logs/`).

Redact before it goes anywhere: tokens (`ANTHROPIC_API_KEY`, `gh[pousr]_…`, Telegram `\d+:…`, any `sk-…`), `/Users/<name>/…` to `~/…`, emails, and the operator's project or company names. Keep only the banner and a few frames.

## 3. Signature and "is it already fixed?"

Write a short stable **signature**: component + error class + first source frame (e.g. `delivery-loop: ECONNREFUSED on captain socket, captain-channel.ts`). Then compare the running version with the latest release (`npm view squadrant version`) and read its changelog and merged PRs for the signature. Fixed in a newer release: go to section 8 with that release as the fix; do not file.

## 4. Duplicates

```bash
gh issue list --repo tu11aa/squadrant --state all --search "<signature>"
gh issue list --repo tu11aa/squadrant --state all --search "<error text>"
gh issue list --repo tu11aa/squadrant --state all --search "<file or function from the top frame>"
```

- **Open duplicate:** do not file. Add a comment only if you bring new evidence (a new environment, a repro, the root cause); otherwise stay silent. Continue with that issue as the tracking issue.
- **Closed and fixed in a release newer than the running one:** update path (section 8).
- **Closed but it recurs:** reopen by commenting with the new evidence and the version; do not open a second issue.
- **No match:** continue.

## 5. Parent epic

`gh issue list --repo tu11aa/squadrant --state open --search "epic in:title"`, then read the candidates that touch the same component (daemon, delivery, status, telegram, captain channel, runtime, knowledge…). Pick at most one that genuinely owns the area. You will link the issue under it as a sub-issue (section 7). Never create an epic, never edit an epic's body. No fitting epic: leave it unparented.

## 6. Root cause

1. Reproduce with the smallest case, in a throwaway worktree of the squadrant repo, never against live crews.
2. Read the code at the top frame and one level out; state the hypothesis in one sentence.
3. Prove it with a **failing test** that fails for exactly that reason. If you cannot make a test or a repro fail, the cause is **unconfirmed**: say so in the issue and do not ship a speculative fix beyond a workaround.

## 7. File or update the issue

New issue only when sections 3 and 4 found nothing. Title `[agent-report] <signature>`. Labels `bug` and **`un-verified`** (create it first if missing: `gh label create un-verified --repo tu11aa/squadrant --color FBCA04 --description "Filed by an agent; not yet confirmed by a human"`). Body: what happened, minimal repro, environment (squadrant version, agent and version, OS, node), the redacted excerpt, root cause (**confirmed** with the test name, or **unconfirmed** hypothesis), what you tried, and the fix PR once it exists. Then link it under the epic from section 5 (`gh api repos/tu11aa/squadrant/issues/<epic>/sub_issues -f sub_issue_id=<id of the new issue>`; the id is `gh api repos/tu11aa/squadrant/issues/<n> --jq .id`, not the number).

The label stays until a human confirms the issue. Interactive: show the operator the title and body, ask y/n. Unattended: file it yourself, at most **one new issue per signature and three per session**. The issue is public: no private repo names, no company references, no secrets, no personal paths.

## 8. Fix

In the squadrant repo, a branch `fix/<slug>` in its own worktree: the failing test first, then the **smallest** change that turns it green. Follow the repo's coding discipline (surgical, no drive-by refactor). Update docs and diagrams the change touches. Open a **draft PR** that references the issue. Never merge it.

## 9. Verify by blast radius

Classify the change by what it touches.

**CLI only** (a command or lib that the daemon does not load):
1. Build and pack: `pnpm build`, then `npm pack` in the repo root (a `squadrant-<version>.tgz`).
2. Install the tarball into an **isolated prefix**, not globally: `npm i --prefix "$TMPDIR/sq-fix" ./squadrant-*.tgz`, then run the failing command from `$TMPDIR/sq-fix/node_modules/.bin/squadrant`. It must pass and the old failure must be gone.
3. Promote (unattended runs blocked by this fault, or the operator says yes): keep the rollback first (`npm pack squadrant@<running version>`), then `npm i -g ./squadrant-*.tgz`. **Do not restart the daemon** for a CLI-only change.

**Anything the daemon loads** (`packages/core` daemon, `squadrantd.ts`, delivery, state machine, shared config used by the daemon, native hooks):
1. Verify on a **throwaway dev daemon**: `squadrant dev up --from <worktree> --build`, reproduce the failure and show it fixed, run the area's tests, then `squadrant dev down`.
2. Promote only if the live daemon is what is broken and work is blocked on it (unattended), or the operator says yes: rollback tarball first, `npm i -g ./squadrant-*.tgz`, then `squadrant heal daemon` (reconciles and restarts squadrantd). Crews keep running in their panes; the daemon rebuilds from its store, but re-check `squadrant status` and `squadrant crew list <project>` right after.
3. If anything looks worse after the restart: reinstall the rollback tarball and `squadrant heal daemon` again.

## 10. Confirm and close the loop

Re-run the original failing step on the promoted build. Comment on the issue with the verification (version, what you ran, result) and link the PR. **Keep the `un-verified` label**: only a human removes it. Unattended: add the fault to the autopilot report under **Squadrant faults**: signature, issue and PR links, whether you promoted, and the rollback command.

## Limits (always)

- No `sudo`. Never edit `~/.claude/settings.json` by hand (squadrant reconciles it), never edit daemon state files by hand, never delete `<stateRoot>` data to "fix" something.
- Never merge a PR, never release or publish to npm, never push to `develop` or `main`.
- Promote (global install, daemon restart) only after section 9 verification passed and only when allowed above.
- Three failed fix attempts on one signature: stop, keep the workaround, leave the issue with your findings.
- Never file noise from section 1. When in doubt, do not file.
