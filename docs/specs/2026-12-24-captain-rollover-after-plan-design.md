# A task's captain rolls over when its plan is accepted (#1320)

Date: 2026-12-24. Status: built (#1320) and checked live with real captains. Builds on the [commander](2026-12-24-commander-design.md) (#1298) and [Claude plugin control](2026-12-08-claude-plugin-control-design.md) (#1243, #1245).

## Why

A task's captain plans and builds in one session. All it read while planning is sent again on every call of the build: three real captains were at 154k, 236k and 255k tokens when their plan was accepted, and a fresh one starts at about 65k. `/squadrant:rollover` cannot help: it knows only the project's captain slot, which is the commander's when the commander is on.

## What happens

| Step | Who | What |
|---|---|---|
| 1 | captain | reports the plan ready, now with a `handoff`: decisions, dead ends, the first step to build. It is kept on the card |
| 2 | operator | accepts the plan: in the tab, on the board or through the commander |
| 3 | daemon | moves the card to In progress and puts two things on the record: a compact under way, and the message that starts the build |
| 4 | captain | in the tab, the reply to `task.accept-plan` tells it to end its turn |
| 5 | daemon | asks the module inside the session to compact. Nothing is typed into the pane. The card shows "Compacting" |
| 6 | daemon | delivers the message: "The plan is accepted and your context was compacted. Build now", the plan file, the handoff. The captain resumes by itself and the card shows "Working" |

The message of step 6 is an ordinary pending message on the record, held until the compact is over. So the captain resumes when the compact worked, when it failed and after a daemon restart.

## Rules

- **Only then.** It runs when a plan of a task's captain is accepted, and never because a context grew. This is one narrow exception to "never auto-compact" (#1243).
- **Small contexts are left alone.** Under 100k tokens, or when the size cannot be read, the captain builds at once, as today. The size is read from the transcript under the folder's real path (Claude files it there, also for a project behind a symlink); an unknown size is written to the daemon log with the task id.
- **A card pulled back while it is compacted** takes the build message with it: the captain is only told to stop.
- **Never typed.** Without an answering module (plugin control off, or a session opened by an older version) there is no compact.
- **A failed compact stops nothing.** The card gives the reason, without "Try again", until the captain's next report. The captain builds with its full context, and the message does not claim that it was compacted.
- **A closed session** is reopened first, without a turn, then compacted, then told to build.
- **Crews, the commander and `/squadrant:rollover`** stay as they are.

## Approaches

| | For | Against |
|---|---|---|
| **A. Compact the same session (picked by the operator)** | keeps a summary of the talk, the tab and the session id; reuses the module | same model; a summary is not empty |
| B. A fresh session from the card | smallest context, could use a cheaper model | what is not in the plan or handoff is lost |
| C. Crews always build | crews already run a cheaper model | every crew report still wakes a captain with its planning context |

## Where it changes

| File | Change |
|---|---|
| `packages/shared/src/planner.ts` | `plan.handoff`; `handoff?` on `report.plan-ready`; `compact` in `PlannerOp.what` |
| `packages/core/src/planner/action.ts`, `engine.ts` | accept the field; on accept decide, set `op`, queue the message, return a `compact` effect; clear a failed compact at the next report |
| `packages/core/src/planner/runtime.ts` | carry the effect out inside `exclusive`, which already holds messages back; reopen a closed session first; read the context size |
| `packages/core/src/planner/brief.ts`, `status-text.ts` | the handoff in the brief, in the reminder after any later compact, and in `task show`; "compacting" in the status |
| `packages/core/src/daemon/planner.ts`, `start.ts` | hand the planner the module route |
| `plugin/hooks/identity.ts` | a side session also declares `compact` |
| `packages/web/src/planner/` | "Compacting" on the card; the reason when it failed; the handoff in the drawer |
| `packages/cli/src/commands/task.ts` | `plan-ready --handoff` |
| `templates/task-captain.claude.md` | give a handoff with the plan; end the turn when the reply says so |
| `docs/reference.md`, commander and board specs and diagrams | the same facts |

## Known limits

- The build still grows the context (one captain went from 236k to 572k). Not solved here; the same step could be offered later between build steps.
- Captains already open when this ships must be closed and resumed once to get the new module.
- For about 5 seconds after a daemon restart a session's module is not connected again: a plan accepted then is built without a compact, and the card says so.
- A daemon that stops during a compact records it as failed, although it may have finished inside the session. The captain is told to build either way.
- t9 (finished gate, Done workflow) and t10 (skills in ordinary sessions, #1317) change the same files. Whichever merges later is rebased.

## Order of work

1. Records, door and runtime, with tests: accept in the tab, on the board and through the commander; under 100k; no module; failed compact; closed session; daemon restart during the compact; the message arrives once and only after the compact.
2. Module verb, card, template, CLI, documents.
3. Live check on a dev daemon with a real captain over 100k: accept on the board and in the tab, see "Compacting" then "Working", the build starts with nobody typing, an unsent draft in the box survives, and the context is smaller. Then the same with plugin control off.

One crew does steps 1 and 2; the captain reviews and does step 3. One draft PR into `develop`.
