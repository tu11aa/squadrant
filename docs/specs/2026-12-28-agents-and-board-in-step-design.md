# Keeping agents and the board in step (#1318)

Date: 2026-12-28. Status: built. Fills the gap the [planner board spec](2026-12-24-planner-board-design.md) left open: "what happens while a session and the board disagree".

## Why

A card that waits for the operator often gets a little more work: the operator types it into the session's tab. The session works, but the card stays under "Waiting for you" with its old title and text. In the other direction, a card put back in the backlog leaves its session open. The operator reads the board to know where things are, so both are wrong answers.

Done when: a "Waiting for you" card whose session is given more work goes back to "In progress" by itself, its title and text follow the new scope, and moving a card to the backlog closes its session. All in the daemon, with no dashboard open.

## The rule

The daemon can see **that** something was typed and **whether** the work changed. It cannot see what the words mean. So:

- the **column** follows facts only, and no model has to remember anything;
- the **title and text** are written by the session, which is the only one that understands the words, and the daemon does not take the next finished report until it has done so.

## Approaches

| | How | Why (not) |
|---|---|---|
| A | The role text tells the session to send its own card back | That is today's state. It works when the model remembers, and it did not |
| B | The daemon marks the card when text arrives, and settles the mark on evidence when the turn ends | **Picked.** Certain for the column, and a question costs nothing |
| C | Compute it from the light alone: finished and working reads as "In progress" | No record of why. A daemon message or a background task would move the card too, and the old report would come back over changed work |
| D | Any typed text takes the finished report back | "ok, done" and "why this way?" would destroy the report that "done" needs |

## 1. More work on a card that waits

### The mark

New field on the task, `more: { at, words, edited? }`. It is set when one of these reaches a card that has a finished report, a plan that waits, or a stopped step:

- a prompt the operator typed, or an answer they gave in the question dialog (`operatorTyped`; what counts as typed does not change);
- a message the operator or the commander sent with `task.tell`, or with `task.resume` to a closed session.

While it is set:

- the finished report, plan or stopped step is kept, but the card does not wait for it. A finished card stands in "In progress", a plan in "Planning". An open question or dialog still shows as usual;
- automatic mode does not accept or say done, and the next phase of a goal does not start on it;
- "done" and "yes" work as before, because what they need is still there.

It is set while steps before review run, too; no further one starts until it is settled. Not set while the steps of Done run without a failure, as the operator's word is being carried out, nor while a step before review waits for the session.

A finished crew's own record is reopened (`reopenCrew`), so that its next question or report counts.

### The session is told

The prompt hook returns one text with the first such prompt: the card is at work again; if this is more work, change the title and text to the new scope first (`task.edit`, keep what still holds), do it, report finished again; if it was a yes, pass it on; if it was a question, answer it and end the turn. The reminder after a compact repeats it. With `task.tell` the same text goes with the message.

### Settling

When the session is idle after the last words, with nothing pending (message, question, background task, wakeup, working child), or is closed:

| What the daemon finds | Then |
|---|---|
| The card was not edited, and the branch is still the checked commit with nothing uncommitted | The mark goes. The card waits again with the same report, without a second notice |
| The card was edited, or the branch moved, or files are uncommitted | The finished report and a stopped run are taken back. The card stays in "In progress", and the session is asked once to report. If it stays silent the card is "Waiting for you: silent", for a crew too |
| A plan | The mark goes and the plan waits again, or the new one does |

Work without code is compared with the commit its own worktree was on. In the project's main checkout it is compared with what lay there at the report (t51): a file that changed since, or a commit that is on no remote, takes the report back. The next one is asked whose that work is (`leftWork`), since a change there may be anybody's.

### Title and text

A finished report, or a crew's done signal, is refused while the mark is set and the card was not edited since. The refusal quotes the operator's words. When the scope did not change, a `task.edit` with the same title is enough: it is the session's statement that it looked. An answer to the session's own question needs no second edit. A title edited by somebody else does not count: the operator may be fixing a typo. Only a Claude session is held to it, since no other agent can say which card it holds. "Done when" stays the operator's and the commander's to set; when it no longer fits, the session says so in its report.

"Send back" (`task.redo`) already moves the card. Its message now also asks for the title and text, without the refusal: a redo is mostly the same scope done better.

## 2. Back to the backlog closes the session

- A session at work is asked to stop at a safe point, as now, and is closed when that turn is over. An idle one is closed at once, and one with an open dialog, which nobody would answer. A captain that moves its own card is closed after its turn.
- It is a close, not an end: tab and session go; worktree, branch, record and conversation stay. Starting the card again reopens the same conversation, as today.
- Reopening a done or dropped card is a move to the backlog too: a session that is still open is closed, with its worktree kept.
- A session in a tab the operator opened is not closed. The reply says so.
- Open children of a captain's card that are not finished go to the backlog with it, by the same rule: nobody would be there to take their reports. When the captain starts again it is told which ones.
- Starting the card again before the close happened calls it off; one that is under way is finished first, then the session is reopened.
- A close that fails is on the card with "Try again", as for every other close.

## 3. Everything else that can disagree

| The board says | The session | What holds |
|---|---|---|
| Waiting for you (finished, plan, stopped step) | works on the operator's words | section 1 |
| Waiting for you | works without the operator (a background task ended, a daemon message) | The card waits. Done checks the commit before each step |
| In progress | ended its turn without a report | Asked once, then "silent" for a captain. For crews the same (built since: t49, [reference](../reference.md#commander-task-records-and-goals-1298)) |
| In progress | closed or crashed | "Lost", with resume |
| Backlog | open | section 2 |
| Done or dropped | open | Closes after its turn. One that was kept open stays; more work there needs a reopen or a new card |
| Child finished, waits for its captain | gets more from its captain | `crew send` moves the card, as today |

## Limits

- Typed text is seen through Claude's hooks. For Codex, OpenCode and Gemini sessions the board's "Send back" or the commander is the way; section 2 works for all.
- Whether text is the operator's is told by its form, as before.
- A turn cancelled with Esc settles the same way, since the idle light decides and not the turn-end hook.

## Not here

Filed as own cards: a crew that ends its first turn without a signal on Manual (built since: t49, [reference](../reference.md#commander-task-records-and-goals-1298)), the commander's unchecked `word`, work in the main checkout that counts as "no code" (built since: t51, [local gate](../reference.md#what-finished-needs-the-local-gate)), and a crew signal kept while the daemon is down that is not checked.
