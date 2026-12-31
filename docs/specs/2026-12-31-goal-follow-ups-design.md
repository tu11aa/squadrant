# Follow-ups of a goal (t87)

Status: built. How it works in detail: [reference](../reference.md#follow-ups-of-a-goal-t87). It builds on [the review loop](2026-12-31-review-loop-design.md).

## Why

A goal should be able to finish with known open bugs, also be released with them, as long as the operator sees them. The review loop already files a card for a bug it could not get fixed, and the live check of a whole goal files one per defect. Neither is linked to the goal, so neither keeps it from being done. But the goal said nothing about them: they were ordinary cards in the backlog, and a sentence in the note of the live check.

## Decisions

| Decision | Instead of |
|---|---|
| **A follow-up is computed at read**, from the card it came from: that card's goal is its goal | a list on the goal, or the goal's id as it was: both go stale when a card changes its goal or a project its group. Cards from before this are right at once |
| **Two sources only:** what the daemon filed for a review, and what the live check of the whole goal filed | every card that a session files; those are ideas, and the report lists them |
| **Open** means not done, not dropped and in no goal. Only open ones are counted | a state of its own that somebody has to set |
| **No new action.** Leaving is `goal.reach`, moving in is `task.link`, dropping is `task.drop` | a second way to do each |
| **Leaving asks nothing more:** the number stands beside the button, the answer and the history name them | a dialog that is clicked away |
| **Moved in, it gets a phase after the last one,** shared by those moved in after it, and the goal check is thrown away | a card without a phase, which Automatic never starts |
| **Moving one into a reached goal opens the goal,** and takes it out of the run | a refusal, or a run that begins again because of one click |
| **The live check of the whole goal is made again** by the rule that exists: there is work that ended after it | a rule of its own |
| **The pull request says what was left,** place and words. The reviewer is told that strangers read it | a card number that nobody outside can open |
| **The daemon looks at those words itself,** with the check that a fix of Patrol's has to pass, on every card; what names something private is only counted | the sentence to the reviewer alone, or a push that stops for words the session did not write |

## Not here

- Fixing a follow-up on a pull request that is still open. Built since, for projects that stack: [stacked pull requests](2026-12-31-stacked-pull-requests-design.md).
- The text of a pull request that is open already.
- A level for what a live check finds. A defect that breaks a "done when" line is a follow-up like any other; the goal check says "partly" or "not met" beside it.
