# Commander phase 1: a commander per project, a captain per task, task records and goals

Date: 2026-12-24. Status: built (#1298), off by default. The board on the dashboard is #1269 and draws what this keeps.
How to use it: [reference](../reference.md#commander-task-records-and-goals-1298). Picture: [diagram](../diagrams/2026-12-24-commander.html).

## Problem

One captain per project takes every task, every question and every report in one pane. A question scrolls away while the operator types about something else, notices from several tasks arrive mixed, and each morning starts with asking "where was I?". Lists that a person or an agent must remember to update go stale.

## What is fixed and what is free

Fixed: only what is needed to answer "where am I?" from records. Every captain and crew is known (task, role, session id, who started it, parent), reports four moments (started, needs the operator, finished, gave up), has its role in its system prompt, and never marks a task done.

Free: how a captain plans, splits and which skills it uses.

## Parts

| Part | Where |
|---|---|
| Types: the read, the door, the records | `packages/shared/src/planner.ts` |
| Records and events on disk | `packages/core/src/planner/store.ts` |
| The door: an action and who asks go in; saved records, events and effects come out. No I/O on sessions | `engine.ts`, `action.ts` |
| The read: light, "waiting for you", facts, goal progress, all computed | `board.ts`, `status-text.ts`, `told.ts` |
| What the daemon does: effects, messages, step timeouts, morning, evening, PR check | `runtime.ts` |
| Wiring | `packages/core/src/daemon/planner.ts`, `planner/requests.ts` |
| Sessions: open, resume, message, close, restart into a role | `packages/cli/src/lib/planner-session.ts`, `planner-host.ts` |
| Who is asking; hooks; MCP tools; CLI | `planner-client.ts`, `planner-hook.ts`, `planner-mcp-tools.ts`, `commands/task.ts` |

## Decisions

1. **The commander takes the project's captain slot.** Mailbox, Telegram topic, restart, compact and liveness key on `captain:<project>` and keep working. A new slot beside it would need a second copy of each. The keys keep the word `captain`; what people read does not: the workspace is `⚓ <project>-workspace`, its first tab `⚓ <project>:commander` or `⚓ <project>:captain`, and a task's captain carries the task id in its tab and its session name ([names](../reference.md#workspace-tab-and-session-names)).
2. **A task's captain is a side session with role `captain`.** Side sessions are recorded, named, resumable and may be many. It gets its own worktree, because several captains may write code at once.
3. **Saved first.** The engine writes the task and its event, then returns an effect. The daemon opens a session by running its own CLI (`task _start`), so a daemon that dies midway leaves a record that says which step was running. On the next start that step is marked failed with a retry. A session that is visibly at work clears a wrong failure.
4. **"Waiting for you" is computed.** A task gets there from reports and facts, and goes back to where it was when the reason is gone. That it needs the operator and where its card stands are two things: a question or a dialog while planning leaves it in Planning, because asking is what planning is. One table decides (`PLANNER_STAYS`); everything that counts or announces goes by the need, not by the column. No session and no person can set or clear it by hand.
5. **No new status set.** The session's light is computed from crew states and session activity. Whether there is a live session to talk to is asked of the session's own report first.
6. **The operator's word is checked in the daemon.** The commander must quote it. A captain may pass on a plan's acceptance only if the operator typed in its tab after the plan was reported; the text is kept in the event. An accepted plan compacts a large captain before it builds ([rollover](2026-12-24-captain-rollover-after-plan-design.md), #1320). This guards against mistakes, not against a hostile process: the role comes from the environment and the session id. Since #1304 a captain needs no word to move, send back, drop or reopen its own card and its children; done and plans stay with the operator, though a captain may pass on a "done" typed in its tab after its finished report.
7. **The record is the truth.** When the operator changes a task while its session works, the session gets one ordinary message and the record says if it was delivered. A closed session gets what it missed when it is reopened.
8. **Crew notices of a switched project never reach the commander's pane.** They go to the captain that started the crew, or stay in the records.
9. **A role enters a running session by a restart in place** with `--resume <id> --system-prompt-snapshot off --append-system-prompt-file <role>`. Without the snapshot flag Claude Code reuses the conversation's first system prompt and ignores the role until the next compact. The process is ended with SIGTERM when it is idle, no dialog is open and nothing is typed and unsent; it is back when a new process has the same session id. The captain restart does the work, with these three differences as an option.
10. **System data and documents are apart.** Task records and events are state. Goals, a task's own copies and the daily log are the operator's documents, in `~/squadrant/planner/`.
11. **A task that is over gives its session back.** "Done" and "dropped" are saved and answered first; the daemon closes the session afterwards, when its turn is over (`closing` on the record, so a daemon restart goes on with it). A turn that never ends is left to the operator, because a killed session can lose work. For the same reason a worktree is removed only when nothing exists only there; when in doubt it stays. A session of the operator's is never closed, unless it took a task and was restarted into its role: then it is squadrant's (t70, #1385).
12. **A dead tab is no open session, and no command fails silently** (#1306, #1311). Open means the agent runs. The record carries what squadrant is doing to a session (`op`, beside the start steps and `closing`) and why it failed; the history says done only once it is. Details: [reference](../reference.md#when-a-command-fails).
13. **A goal is never closed for good** (#1307–#1310). `goal.reopen` undoes reached, let-go and deleted; a task of a reached goal that is reopened, by anyone, reopens the goal. One rule for "Mark reached", in the engine: always possible on an open goal, held back once by open work, which it names, until the second try says `withOpen`. All tasks done is one notice per time it becomes true, remembered on the goal (`allDoneAt`), so a restart does not repeat it. Carry over takes the due dates of the open work along. A done task keeps its goal. "Undo" of a drop (#1303) restores from what the drop wrote on the task (`beforeDrop`), not from what a page remembers.
14. **A captain may hold no task, and a taken task has a worktree** (#1317). See [captain without a task](2026-12-24-open-captain-design.md). The commander's rule "only through a task record" has this one exception.

14. **Finished is checked, and Done runs the project's own steps.** The daemon looks at the work before a finished report counts (`finish-check.ts`), because a card once was done with its commits on no remote. What done does is the operator's own list of steps per project (`workflow.ts`), not free text for a session and not a workflow of one agent: a command needs no agent and no permission prompt, the run goes on from the step that failed, and it works for every agent. A `session` step is there for what needs a skill or a person's yes. The run is kept on the record beside the stage, so nothing counts a task as done before it is. Since #1357 the file holds two lists: `pre-done` runs when the local gate passed, before the operator is asked (push, draft pull request, checks, a review), and `done` runs at their word (merge). A step that fails in either goes to the task's session first, with its output and the files that conflict with the base; the operator's "done" stands and goes on by itself; the session solves up to three failures in a row, and at the fourth it changes nothing, explains it and the operator decides (t65: from the third on nobody was told, and a card stood still for hours). What a review finds counts for itself since t86, one finding at a time: [the review loop](2026-12-31-review-loop-design.md). A card that is moving (its start, before review, Done) follows one display rule: dashed in the column it moves to, its steps with who does each, not counted until through. Details: [reference](../reference.md#what-finished-needs-the-local-gate).
15. **A goal's plan is computed, not kept** (#1342). A phase is the `step` of a goal's own tasks; there is no list on the goal, because every link, unlink, drop and group change would have to repair it, and no "waits for" between tasks, because that is a graph to draw. A phase is through when its tasks are finished, not done: the first plan that ran this way started its second wave on pull requests that were still in review. The next phase is announced once (`phaseAt` on the goal, like `allDoneAt`) and starts on the operator's word only. Acting on the announcement without that word is a mode of its own, not built yet. Details: [reference](../reference.md#the-plan-of-a-goal-1342).
16. **Who decides is a mode of the project** (Manual, Patrol, Automatic). The daemon decides by rule for the goals the operator put in the run; the commander stays outside the work and is asked only for what scripts could not solve. See [automatic mode](2026-12-27-planner-automatic-mode-design.md).
17. **A session that takes a task is its captain, on its own model** (t73). Before, the session judged hard or easy, and an easy task made it a crew with a role text and tools of its own: a second kind of crew to keep, and a session that could not split the work when it grew. Now there is one outcome. What an easy task saved, the plan step, the captain may leave out itself with a reason on the card (`report.no-plan`), only where the operator sits in the conversation and never where automatic mode decides. The model comes from the conversation file, with Opus as the least. A step of another card cannot be taken: two levels only.

## Not built here

- Any screen: that is the [board](2026-12-24-planner-board-design.md) (#1269). It added three small things to this layer: a chat (`chat.ask`, `chat.reply`), and the request `planner-tab` (options of a crew's open dialog, or bring a task's tab to the front).
- Questions between the commanders of two projects.
- Agents other than Claude. Registering and reporting go through the CLI and MCP, so the door is open: opening and resuming a session is the Claude-only part.
- What a session and the record do while they disagree for longer than one message. The record wins, the session is told once. Built later: [agents and the board in step](2026-12-28-agents-and-board-in-step-design.md).
