# Lid-closed light mode

Status: built on branch `feat/lid-light-mode`; the closed-lid reading is **not yet verified on the operator's machine** (see "Open test").
Extends [the status observer](2026-11-10-status-observer-design.md) (epic #1180, native session status).

## Why

The operator keeps the Mac awake with `caffeinate` and sometimes closes the lid to carry it in a bag. If agents then
run builds, full test suites or live checks, the fans spin inside a closed bag and the machine overheats.
Agents should still code and research (inference is remote, so that costs the laptop almost nothing).

## Decisions (operator, 2026-11-30)

| # | Decision |
|---|---|
| 1 | Trigger: lid closed **and** on battery. Charging with the lid closed means an external display or another machine is in use, so full work continues. |
| 2 | Do **not** freeze agents (no `SIGSTOP`). Spawning crews, coding and research continue; only heavy commands are held back. |
| 3 | Two layers that cover for each other: the daemon messages each open captain once per change (like the GitHub reactor), and a `PreToolUse` guard denies heavy Bash commands. |
| 4 | No new status file: the state is condition `machine.PowerMode` in `status/current.json`. |
| 5 | "Heavy" is a configurable regex list, not a guess: built-in defaults plus `denyPatterns` / `allowPatterns`. |
| 6 | Opt-in (`status.lidGuard.enabled`), read live every poll. |

## Design

- `daemon/power-mode.ts`: `parsePowerState` (pure; `ioreg -r -k AppleClamshellState` + `pmset -g batt`), `createLightModeWatcher`
  (2-sample debounce both ways; unknown reading = normal; disabled = normal), `readLightMode` (hook side, fails open when the file is missing, corrupt or older than 2 min).
- `StatusObserver.setPowerMode` records the condition and the `machine:light-mode` incident. The observer still only records.
- `squadrantd.ts` polls (default 20 s), and on a change appends one `captain.message` per open project.
- `decideHeavyCommand` (agents/interactive/claude.ts) + `heavyCommandGuard` (cli hooks.ts) deny heavy Bash in captain and crew sessions. Quoted text is stripped before matching; bare tool names (`tsc`, `vitest`…) only count in command position.

## Limits

- Claude-only hard guard. Codex/opencode/gemini get the captain message only. Follow-up: generalize via the projection layer (#31).
- A script that runs a build inside is invisible to the regexes.
- A failed captain message is logged, not retried (the guard is the backstop).
- Closing the lid on battery normally makes macOS sleep, which the suspension clock already handles. This mode matters when something keeps the machine awake (`pmset disablesleep`, Amphetamine, a charger without a display).

## Open test

The operator's `lidlog.sh` experiment (lid closed on battery vs charging, with their usual `caffeinate`) is pending. It decides whether the
"on battery" condition is right or whether lid-closed alone should trigger. The parsers were checked against live output with the lid **open** on AC only.
