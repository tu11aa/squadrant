---
name: merge-cards
description: Merge two cards of a squadrant project that are about the same work, without losing text or links. Use when told to "merge t7 and t3", "these two are the same", "combine these cards", or when two cards turn out to be duplicates.
---

# Merge two cards

`task.merge` does the merge and loses nothing. Your part is before and after it: which card stays, and one clear text at the end.

With the `planner_*` tools use those; every step also works in a terminal.

1. **Find the pair.** Both named: go on. One named, or none: `planner_find` (`squadrant task find <words>`) with the words of the work.
2. **Read both in full:** `planner_task` (`squadrant task show <id>`), and their tickets. Same work means one result would finish both. Two parts of one ticket, or one that builds on the other, are not the same: say so, and offer to relate them instead (`squadrant task attach t7 t3`).
3. **Choose which stays.** The one that was started. Neither was: the one with the clearer text or more history, else the older one. The one that goes must be in the backlog and have no open child cards.
4. **Get a yes.** The merge is the operator's decision. Say in two or three lines: which stays and why, what goes into it, and anything the two contradict each other in. A captain merging two of its own child cards needs no yes. If the operator's own words already name both cards and which one stays, that is the yes.
5. **Merge:** `planner_do` with `{"type":"task.merge","id":"<goes>","into":"<stays>"}` and the operator's words as `word` (`squadrant task merge <goes> <stays> --word "<their words>"`). Refused: the reason says the way out. Do that only if it is yours to do; otherwise tell the operator.
6. **Make the text one piece.** The card that stays now has both texts, one below the other. Rewrite it with `task.edit` (`title`, `text`) as one task:
   - every statement of both texts stays, in the operator's own words where they are quoted; say the same thing once;
   - every link stays;
   - where the two contradict each other, keep both and mark it as open. Do not choose.
   Leave it as it is when it reads well already, or when a session works on the card: it has the text, and a second message only interrupts it.
7. **Say what happened** in two lines: which card stays, which was dropped, what is open. The dropped card keeps its record and can be brought back (`task.reopen`).
