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

**Record.** Written at spawn: `{ name, project, role, topic, agent, cwd, branch?, sessionId?, state, createdAt, lastActiveAt, finishedAt?, finishedBy? }`. Claude sessions get a pre-generated id passed as `--session-id`; agents without resume are recorded without one (agent-neutral record, clean refusal).

**Finished** = handoff sent (`runtime send --from side:<name> … "🗒 Side handoff …"`, detected in `runRuntimeSend` via `noteSideHandoff`, queued or delivered), `side close`, or `side done`. The first reason wins. Anything else (tab closed by hand, workspace closed, cmux restart, reboot) leaves it open, because the operator may close a tab themselves.

**Resume** (`side resume`, MCP `side_resume`): refuses a finished session, a session already in a live tab, and a session without a recorded id. A debug session's pruned scratch worktree is recreated on its recorded branch (`restoreWorktree`: `git worktree prune` + `git worktree add <path> <branch>` + dependency install), refusing when the branch is gone. Then `launchSideTab` with `session: { kind: "resume" }`: identical to spawn except `--resume` for `--session-id` and no first turn. Pinned on a test.

**Auto-resume.** `squadrant launch <project>`, when it created the captain workspace (not when it only switched to a running one), resumes every open, non-live side session with a session id. Opt-out `defaults.sideAutoResume: false`.

**Captain vs side (#867).** Side sessions are resumed by explicit id only, so a side never reopens as the captain and the captain's session never reopens as a side. A claude captain itself still resumes with `claude -c` (newest session in its cwd), which research side sessions share; auto-resume waits until the captain has registered its own session (registry entry on its socket, up to 60 s) before reopening any side, so this launch's `-c` is resolved first. The underlying `-c` ambiguity across launches is #867 (open, `watching`); the fix there is to resume the captain by its recorded id.
