# Autopilot: ship an approved plan while the operator sleeps

Status: built on branch `feat/autopilot`, stacked on `feat/lid-light-mode` ([lid light mode](2026-11-30-lid-light-mode-design.md)) with `gh stack`.
Not yet run end to end with a real captain overnight.

## Why

The operator already works in "full drive": approve a plan, let the captain run it. Overnight there is nobody to answer a crew's
question, and the laptop is closed in a bag, so gaps must be decided, not asked, and the machine must stay cool.

## Decisions (operator, 2026-12-01)

| # | Decision |
|---|---|
| 1 | Captain-side behaviour is a skill (`squadrant:autopilot`); **tracking is the daemon's job** (CLI starts a run, daemon watches it). |
| 2 | Sleep is disabled with `pmset disablesleep`, charger connected, lid closed. The operator runs the sudo command; squadrant checks it and reminds to undo it. |
| 3 | The captain may create PRs, merge crew PRs and small PRs into one integration branch, and open one big PR. It may **not** merge into the base branch (develop). |
| 4 | Context: compaction at safe boundaries with the operator's own thresholds (his `captainSoft` is 250k), not a number baked into the skill. |
| 5 | Blockers: the captain answers by control channel, falls back to pane keystrokes (`crew answer`, `runtime send`) when nothing is received. Safe option only. |
| 6 | Gaps are decided (safest reversible option) and logged, and reported at the end. Unsafe items are parked under "needs you". |
| 7 | A crew asking the operator to press OK is either taken over by a captain-spawned subagent, or accepted in the pane by the captain after a malicious-request check (accept only in-scope, local, reversible, self-originated requests; unsure = decline). |
| 8 | A squadrant fault must not block the night: diagnose, heal, route around, fix only through a crew validated on a throwaway dev daemon; faults go in the report, issues are not filed overnight. |

## Design

- `core/autopilot.ts`: run record (`<stateRoot>/autopilot/<project>.json`), pure `evaluateAutopilot` (latched messages), pure `autopilotPreflight`, `parseMachineSafety` (`pmset -g batt`, `pmset -g`).
- `cli/commands/autopilot.ts`: `start` / `stop` / `status`, with injectable deps for tests. `crew approve --base` retargets the PR.
- `squadrantd.ts`: a 60 s tick like the GitHub reactor: re-reads the run, task store, context meters and machine safety each time; appends one `captain.message` per change.
- Machine and run state are not added to the status observer: a run record is configuration of a run (plan, branch), not a status. The lid guard keeps the machine condition in the observer.

## Limits

- The daemon does not compact the captain itself: a compact without a fresh handoff loses state, so it nudges and the captain runs rollover.
- A blocked-crew escalation is a mailbox message (delivered through the captain channel, pane fallback), not a direct pane paste.
- If the machine is unsafe the daemon only tells the captain; it does not stop crews.
- `disablesleep` left on is the main hazard (a hot laptop in a bag): the report, `stop` and `notify` all say to undo it.
- Claude captains only (the skill depends on rollover and the peer channel).

## Open

- First overnight trial on a dev daemon, with a small plan, before relying on it.
- Whether the daemon should also stop spawning when unsafe (needs a spawn gate in crew-spawn).
