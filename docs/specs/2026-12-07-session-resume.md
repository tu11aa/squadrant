# Session resume: side sessions and crews (#1065, #1064)

Date: 2026-12-07 · Status: implemented · Issues: [#1065](https://github.com/tu11aa/squadrant/issues/1065) (side sessions), [#1064](https://github.com/tu11aa/squadrant/issues/1064) (crew resume)

## Problem

On 2026-12-07 the operator closed the squadrant cmux workspace and two unfinished side sessions vanished: side sessions had no persisted record (tabs only), so nothing said they were unfinished and nothing could bring them back. A closed crew could not be reopened either, even though its TaskRecord has carried the claude `sessionId` since #1055.

No snapshot is needed: Claude keeps each session's transcript on disk, so `claude --resume <sessionId>` from the original cwd brings the context back. What was missing is the record and a relaunch through squadrant's own launch path (fresh messaging socket, env, delivery binding). cmux restore is not relied on: it replays argv without the `--messaging-socket-path` value (#868, #1202).

## Names

| Name | Meaning |
|---|---|
| side record | `<stateRoot>/<project>/side/<name>/record.json`, one per side session |
| open / finished | side record state; finished only when ended on purpose |
| launchSideTab | the one side launch function shared by spawn and resume (`packages/core/src/side-session.ts`) |
| launchClaudeCrewPane | the one claude crew launch function shared by spawn and resume (`packages/core/src/crew-spawn.ts`) |
| resume.json | `<stateRoot>/<project>/<taskId>/resume.json`: a crew's launch params and closing branch |

## Side sessions (#1065)

**Record.** Written at spawn: `{ name, project, role, topic, agent, cwd, branch?, sessionId?, state, createdAt, lastActiveAt, autoResumedAt?, finishedAt?, finishedBy? }`. Claude sessions get a pre-generated id passed as `--session-id`; agents without resume are recorded without one (agent-neutral record, clean refusal).

**Finished** = handoff sent (`runtime send --from side:<name> … "🗒 Side handoff …"`, detected in `runRuntimeSend` via `noteSideHandoff`, queued or delivered), `side close`, or `side done`. The first reason wins. Anything else (tab closed by hand, workspace closed, cmux restart, reboot) leaves it open, because the operator may close a tab themselves.

**Resume** (`side resume`, MCP `side_resume`): refuses a finished session, a session already in a live tab, and a session without a recorded id. A debug session's pruned scratch worktree is recreated on its recorded branch (`restoreWorktree`: `git worktree prune` + `git worktree add <path> <branch>` + dependency install), refusing when the branch is gone. Then `launchSideTab` with `session: { kind: "resume" }`: identical to spawn except `--resume` for `--session-id` and no first turn. Pinned on a test.

**Auto-resume.** `squadrant launch <project>`, when it created the captain workspace (not when it only switched to a running one), resumes every open, non-live side session with a session id. Opt-out `defaults.sideAutoResume: false`.

**Once (#1272).** A session that is over but had nothing to report is closed by hand, stays open and came back at every restart. So an automatic resume stamps `autoResumedAt`, and a later launch prints how to reopen or finish the session instead of resuming it. A prompt the operator types clears the stamp (the `prompt-submit` hook, matched on `SQUADRANT_SIDE_PROJECT`/`SQUADRANT_SIDE_NAME`), so a session still being worked in survives the next reboot too. A failed resume leaves no stamp; `side resume` ignores it. Nothing is deleted.

**Captain vs side (#867).** Side sessions are resumed by explicit id only, so a side never reopens as the captain. The other direction was a live bug: a claude captain resumed with `claude -c` (newest session in its cwd), which research side sessions share. In the 2026-12-07 dev-daemon check, relaunching the closed workspace made the captain reopen side session `rs3` (finished by its handoff) as the captain, and its `SessionStart` then recorded that id as a captain session. Fix: a non-fresh claude captain launch resumes `captainResumeSessionId` (its newest registry session with a transcript, excluding every side-record session id) via `claude --resume <id>`; `-c` remains only when nothing is recorded. Auto-resume also waits until the captain has registered its session (up to 60 s) before reopening sides, which covers the `-c` fallback. Issue #867 stays the place for anything beyond this (e.g. persisting the id in `captain.json`).

## Crew resume (#1064)

`crew resume <project> <name|taskId> [--message]`, MCP `crew_resume`.

**Same launch as spawn (operator requirement).** The claude branch of `runCrewSpawn` was split so spawn and resume call one function, `launchClaudeCrewPane`: router `--settings`, per-crew hooks, the driver command (permission mode, `-n`, `--add-dir`, model, effort, messaging socket), the tab, the env prefix and the launch line. The router env comes from one shared `resolveClaudeRouterEnv`. The only inputs that differ are `session: { kind: "resume" }` (driver: `resumeSessionId` ⇒ `--resume <id>` instead of `--session-id <id>`) and the init prompt (spawn: the brief; resume: `--message`, else none). Model, effort and backend are persisted at spawn in `resume.json` so a resume reproduces them exactly; a crew spawned before this change resumes on today's config defaults with a native backend. `crew-resume.test.ts` asserts the driver options and the launch line are equal except for those two items.

**Same task (operator requirement).** No new dispatch: the SAME TaskRecord is reopened, keeping taskId, briefSeq, sessionId, branch and history. The task's `messagingSocketPath` is reused (its stale socket file is removed first), so the daemon's peer channel, receipts and lifecycle routing need no re-registration; hooks fire with the same `SQUADRANT_CREW_TASK_ID`. State:

| From | `crew resume` | `crew resume --message` |
|---|---|---|
| done / failed / cancelled / any | awaiting-input (`task.reopened` + `awaitingInput`) | working (`task.reopened`) |

The awaiting-input reopen pushes no CREW IDLE (the captain asked for it) and does not arm the #1017 reply flag; `SessionStart(source=resume)` maps to nothing, so the booting session does not flip it to working.

**Worktree.** `crew close` writes the branch the worktree had checked out into `resume.json` before pruning it (crews often switch off `crew/<name>`). Resume recreates a missing worktree with `restoreWorktree` on that branch (fallback: `crew/<name>` derived from the path) and refuses when it is gone, before reopening anything.

**Refusals.** Live tab with that name (never twice: use `crew send`); provider other than claude (opencode/codex: no recorded session squadrant can reopen yet; refuse with a clear message rather than guess); no recorded `sessionId`/`messagingSocketPath`; live crew tabs ≥ `defaults.maxCrew` (operator-held not counted).

## Not in scope

The wider #1202 recovery epic (captain auto-recovery on daemon boot, thread recovery). A cheap shared seam for it exists now: both records (side record, TaskRecord + `resume.json`) carry everything a relaunch needs, and both relaunch paths are plain functions (`runSideResume`, `runCrewResume`) a daemon-side recovery could call.

Diagram: [`docs/diagrams/2026-12-07-session-resume.html`](../diagrams/2026-12-07-session-resume.html).
