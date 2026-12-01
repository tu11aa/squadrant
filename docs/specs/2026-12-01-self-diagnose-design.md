# Self-diagnose: squadrant fixes squadrant

Status: skill only (`plugin/skills/diagnose/SKILL.md`), on branch `feat/self-diagnose`, stacked on `feat/autopilot`. Not exercised on a real fault yet.

## Why

During an unattended autopilot run a squadrant fault (daemon down, stuck delivery, a crashing command) used to block the whole night:
the captain could only route around it. The operator wants squadrant to diagnose and repair itself, and to open the issue itself.

## Decisions (operator, 2026-12-01)

| # | Decision |
|---|---|
| 1 | A separate skill and a separate PR, not part of autopilot. |
| 2 | Steps: error, root cause, duplicate issues, parent epic (+ the steps below that I added), then fix. |
| 3 | CLI-only fix: tarball. Daemon fix: dev daemon, or restart the real daemon where possible. |
| 4 | In this case squadrant may open the issue itself, tagged un-verified. |

## Steps added beyond the ask

Noise filter first (529/429/network/config are not defects); a redaction pass on all evidence; a signature; "already fixed in a newer release?"; a failing test as proof of the root cause (no test, no speculative fix); a rollback tarball before any promotion; a post-promotion re-check; three-attempt cap.

## Calls I made (check them)

- `un-verified` is a **new label** (closest existing: `watching`, which means "root cause not confirmed, observe"). Created on first use.
- "Restart the daemon where possible" is allowed only when work is blocked by that fault (or the operator says yes), after dev-daemon verification, with a rollback tarball. This is narrower than "always", and it departs from the standing rule to live-check on a dev daemon only, on purpose: that rule is about branch builds under test, not a verified fix that unblocks a run.
- CLI-only promotion installs the tarball globally but **does not restart the daemon**. Note that the daemon runs from the same installed `dist/`, so the next daemon restart picks the new build up.
- Unattended filing cap: one issue per signature, three per session (the interactive rule is one per session by judgment).
- `CLAUDE.md` "Reporting squadrant bugs" gets an unattended exception. `AGENTS.md` (the canonical file per the multi-agent direction) holds an older duplicate of that block and was **not** touched.

## Limits

- Claude-first: the skill assumes `gh`, `npm`, and the `squadrant` CLI; the squadrant repo must be registered or reachable for the fix step.
- No sudo, no hand edits of managed files, no merge, no release.
- A fix that needs the lid-closed guard lifted (a build and tests while the machine is in light mode) waits or is verified in CI.
