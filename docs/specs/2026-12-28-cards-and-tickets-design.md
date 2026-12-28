# Cards and tickets: one look before a card is made, every ticket shown, two cards merged (#1327)

Date: 2026-12-28. Builds on the [commander](2026-12-24-commander-design.md) and the [planner board](2026-12-24-planner-board-design.md).

## Why

Most work starts as a ticket, and some small work has none. The planner did not know the difference: a card was made without a look at what exists, it showed one ticket even when it had three, and two cards about the same thing could only be handled by dropping one, with its text and links.

Done when: an existing ticket is looked for before a task is created, a card shows all its linked issues, and two cards can be merged (board and command line, plus a skill) without losing text or links.

## 1. A look before a card is made

A script can find candidates. Only a reader can say if two texts mean the same thing. So the look is a tool, and the daemon asks for its result.

**The tool.** `planner_find {query}`, in the terminal `squadrant task find <words>`. It ranks by how many of the words occur, title before text:

- the cards of the project, also done and dropped ones, with their column and tickets;
- the GitHub issues of the project's repository, open ones and the newest 100 closed ones, each with the card that has it already.

It runs in the caller's process, so a slow GitHub never holds the daemon. When `gh` cannot answer, the cards are still listed and the reply says that tickets were not searched. ClickUp, Linear and Jira are not searched; the reply says so, and an agent that has their tools uses those.

**The question.** `task.create` gets a field `ticket`: an address, or `null` for "looked, there is none".

| Who | Without `ticket` and without a ticket in the text |
|---|---|
| Commander, captain, crew, any other session, for a card without a parent | Refused, with the sentence that says how to look |
| Operator (board, terminal) | Taken |
| Child cards | Taken: the parent has the ticket |

**A ticket that another open card has.** An agent is refused, and the refusal names that card: go on there, or pass `split: true` when the ticket is really done in several cards. The operator's card is made, and the reply names the other one. The same line comes with `task.attach`.

The commander's text gets the step "Is it there already?" before "Create it". A match that is clearly the same work: say so and use that card or ticket. Not sure: name both and ask. It never opens a ticket by itself.

## 2. Every ticket on the card

`PlannerCard.tickets` replaces `ticket`: every GitHub, ClickUp, Linear and Jira issue link in the title, the text and the attached links, each once, in that order. The card face shows all of them; the drawer shows them with title and state.

**State.** For GitHub issues the daemon reads title and state, with the pull request poll (every 5 minutes), for cards that are not done or dropped, each address once per round. It is kept in `t.ticketState[url]`. A closed ticket is grey and says "closed". The status names an open card whose tickets are all closed. The reply to "done" names tickets that are still open.

squadrant writes nothing to a ticket. A comment or a close is seen by other people, and a project that wants it has the steps of `done.yaml`, or `Closes #n` in its pull request.

## 3. Merging two cards

`task.merge {id, into}`: `id` goes into `into`. In the terminal `squadrant task merge t7 t3`.

What `into` gets:

| Field | |
|---|---|
| text | its own, then `Merged from t7 "title" (date):` and the whole text of the other |
| links, files, related cards | both, each once. The pull request, plan and prototype of the other come as links and files, never as its own |
| done when, unsure | both when both have one |
| goal and phase | its own; the other's when it has none. Two different goals: its own, and the reply says so |
| due | the earlier one |
| difficulty | hard when one of them is hard |
| title | its own |

The other card is dropped with `mergedInto`, and its own record is not changed, so nothing can be lost. "Back to backlog" brings it back. Its open session is closed as with a drop; branch and worktree stay.

Refused, each with the reason and the way out:

- a card with itself, or cards that are not on the same level (both without a parent, or children of the same one);
- one of them is done or dropped;
- one of them is being started;
- the card that goes is not in the backlog (it is at work, or its finished work waits): merge the other way round, or put it back first;
- the card that goes has open children;
- the steps of Done or before review run for the card that stays.

The session of the card that stays gets the added text. A closed session is not opened for it; the reply says that it has not heard. When that card waited for the operator, it is more work, by the rule of [#1318](2026-12-28-agents-and-board-in-step-design.md).

**Who.** The operator. The commander with the operator's words. A captain for two children of its own card. Automatic mode never merges.

**On the board.** "Move to" in the drawer gets "Merge with another card": pick a card (those with the same ticket first), see which stays and what it gets, swap, merge. The card that was started stays by default, else the older one.

**The skill** `merge-cards`: find the pair, read both, propose which stays and why, get the yes, merge, then bring the title and text of the card that stays into one piece without losing a statement. It only calls the action, so another agent does the same from the terminal.

## Approaches

| | How | Why (not) |
|---|---|---|
| A | Only the commander's text says "look first" | It works when the model remembers. The same was true of difficulty until the daemon asked for it |
| B | The daemon asks for the result of the look; a tool does the search | **Picked.** Nothing is guessed by a script, and nobody forgets |
| C | The daemon searches by itself and refuses similar cards | A word match is no proof. It would block good cards and hold the daemon on GitHub |

For the merge: one new card out of two would lose the session, the history and the number people use. One card stays.

## Limits

- An agent can pass `null` without a look. The history says "no ticket was found", so it can be seen.
- Text of a card is not copied to its ticket, nor back.
- Two cards of different projects are not merged.
- A session that takes a new task (`session.take` with a title) and a crew spawned without a card are not asked for a ticket; the skill `take-task` says to look first.

## Order of the work

1. Shared types, tickets on the card, merge and the create rule in the engine, with tests.
2. `task find`, `task merge`, `--ticket`, the MCP tool, the ticket poll.
3. The board.
4. Skill, role texts, reference and diagram.
5. Live check on a dev daemon, with the real board page in a browser.
