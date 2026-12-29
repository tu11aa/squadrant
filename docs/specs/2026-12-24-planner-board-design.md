# Planner board: the screen on the task records (#1269)

Date: 2026-12-24. Status: built, on top of the [commander](2026-12-24-commander-design.md) (#1298).
How to use it: [reference](../reference.md#the-board-1269). Picture: [diagram](../diagrams/2026-12-24-planner-board.html).

## Why

The commander answers "where am I?" in its tab. Several projects with several captains each still mean several tabs to look at. The board shows the same records on one page and lets the operator act on them there. It is a shortcut: every action also works in a tab, through the commander and in the CLI, with the same result.

## Shape

```
browser page ── GET data / task / doc / dialog ──► dashboard server ── planner-board, planner-events, planner-tab ──► daemon
             ── POST act {do, project, action} ──►   (own origin only)  ── planner-do, by operator via board ────────►
```

| Part | File in `packages/web/src/planner/` |
|---|---|
| The panel: reads, the one actor, files of a record | `panel.ts` |
| What shows where: groups, filters, sorting, the light, moves, notifications. No DOM; the tests run it as it is | `view.ts` |
| Markup | `client-cards.ts` |
| State, drawing, clicks, keys, drags | `client.ts` |
| Styles | `style.ts` |

No front-end framework and no build step: the page is one HTML document with its script as text, like the Documents tab.

## Decisions

| Decision | Instead of |
|---|---|
| The page keeps no stage, holder or goal state. It asks every 2 seconds with a mark of what it has and gets nothing while nothing changed | a second store, or a push channel from the daemon |
| After a dashboard update an open tab loads the new page by itself. While anything is open or typed it says "New version" and waits (each read names the page's build) | a reload button, which would drop typed text |
| A redraw patches the page in place, by key. The drawer, typed text, focus and scroll stay; while a card is dragged nothing is redrawn | replacing the HTML, which loses all of them |
| A refused move is sent to the door and its own sentence is shown. The page only colours the column while dragging | the rules a second time in the page |
| The board's filter starts on "Everything" | "This week": most tasks have no due date, and running work would be invisible at first sight |
| A card that leaves the backlog for In progress goes back to the captain or crew that held it; one nobody held goes by its difficulty. To Planning it always gets a captain | a captain every time: a card done by a crew and reopened lost its conversation |
| A planning card that asks stays in Planning, first in the column, and is answered there. In progress a question moves the card to "Waiting for you" | moving it on every question: planning is asking, and the card jumped back and forth |
| The board's filter hides no card that needs the operator. What a column's own filter, a project or a goal hides is counted in that column, and another group's waiting cards on its button | a filter that silently hides a question |
| Chat is two actions and two events (`chat.ask`, `chat.reply`) | reading the commander's answers from its screen or its transcript |
| A chat message carries no decision; the commander names the card and its button | treating chat text as the operator's word: a relayed message can be imitated, a button on the page cannot |
| Dialog options are read from the crew's screen when a card with an open dialog is on the page, and only for crews | options on the record, which go stale; answering a captain's dialog, which `crew answer` cannot do |
| An answer names the question it was written for and a pick the dialog it was shown for; the door refuses both when another one is open by now | trusting that the page is up to date: a "Yes" could approve the next dialog |
| Closing the session of a finished card is quiet: a line in its history, no notification. Only a session that is still open after a minute shows, with a button | a notice for every card that is ticked done |
| The daemon holds "Mark reached" back and names the open work; the page only shows its list and sends the second yes (#1308). "Undo" after a drop, Mark reached, Let go or Delete is one action of the door | the page deciding what is open, or remembering what to put back |
| While a captain is compacted after an accepted plan (#1320) the lamp says "Compacting"; a failed compact shows its reason with no "Try again" | a new session light, or a retry the captain no longer needs |
| The phases of a goal come with the read, with the titles of their cards (#1342); the page draws a mark per phase and one button | working them out in the page, which does not have the cards of projects that were not asked for |
| Seen marks and filters live in the browser | the record: they are about this screen, not about the task |
| A panel page cannot be framed by another site | relying on the origin check alone, which a click guided by a frame passes |
| Settings and Report are views beside the board, on the same page: the mode, the run, the limits, the patrol and `done.yaml` | a tab of its own in the dashboard: the mode belongs to the cards it moves |
| The settings and the report are read when they are looked at, not with every read of the board | a board that carries a file and a report nobody looks at |
| An edited `done.yaml` is checked before it can be saved, and saved only over the text it was edited from | writing over a change made by hand or by a session meanwhile |
| A search pauses every filter and looks at number and title only (t36) | filtering inside the filters: a card asked for by number would stay hidden |
| A goal opens in the drawer (t64): one Save for text, period and last day; its cards are linked and taken off at once, with Undo | saving each field by itself: every change is a message to each session at work on the goal. The old form in the side bar had no room for the cards |
| The live check is a link on the card and on the goal (t64), given by the page's server only when the file is there | leaving it under Documents in the drawer: three clicks, and the operator looks for it on every finished card |

## Not here

- What happens while a session and the board disagree. The operator's move is saved, the session gets an ordinary message, the card shows if it arrived. The rest is [a design of its own](2026-12-28-agents-and-board-in-step-design.md).
- Starting the dashboard with the daemon.
- More than one user.
