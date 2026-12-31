# The review loop: three levels, tries per finding, five rounds (t86)

Status: built. How it works in detail: [reference](../reference.md#the-rounds-of-a-review-t86). It replaces the one shared count of t65 for what a review finds.

## Why

A card failed four reviews and stopped its goal overnight. Its reviews had 14, 2, 3 and 1 findings; 19 of the 20 were fixed. All of them counted the same, a small one like one that loses data. Rounds 2 and 3 named further old places of one open-ended finding of round 1, so it could never be "solved". Findings were cut at 300 characters. One count of three failures in a row then stopped the card.

## Decisions

| Decision | Instead of |
|---|---|
| **Three levels, set by the reviewer:** a blocker is never merged, a bug can wait for a card of its own, a minor finding is only written down. A finding without a level is a bug | one kind of finding, or the builder's word on how bad it is |
| **Tries are counted per finding.** After three a bug becomes a follow-up card and the work goes on; a blocker waits for the operator | one count for the card |
| **At most five reviews in a loop.** From the fifth on nothing goes back | a loop that new findings keep alive |
| **An earlier finding is judged by the places it named.** Another old place is a finding of its own, `case of F2`, and gets a follow-up at once unless it is a blocker | a finding that grows with each round |
| **A second fresh agent tries to disprove the blockers** of a round, all at once. Without an answer they stand | a card stopped by a finding that is wrong |
| **The daemon counts and decides**, `squadrant task review` only says what the reviewers said | two writers of one count |
| **The answer stays plain lines.** Long texts broke JSON answers; the list counts, not the word PASS or FAIL | a JSON answer |
| **"Let it pass" for a blocker needs the operator:** they typed or did something on the card after it was found | a session that writes itself a pass on its own card |
| **A follow-up is not linked to the goal**, it only names it: a linked open card would keep the goal from being done | |
| **Failed pushes, checks and conflicts keep their own count** of three in a row; a round of findings does not touch it | |
| **A fix of Patrol's with a follow-up waits for the operator** | a fix with a known bug that nobody saw merged by itself |

## Compact

A session gets a round's findings with a small context: at 100k tokens or more it is compacted first, and so are the captain's idle crews. While it works the existing limits count (`contextBudget.captainHard`, `crewGate`). Nobody can compact a session in the middle of a turn from outside, so it is asked to commit and end its turn, compacted, and told to go on. The module inside the session does it; nothing is typed, and a compact that fails stops nothing.

## Not here

The follow-ups of a goal on the board and in its report are in [their own design](2026-12-31-goal-follow-ups-design.md). Stacked pull requests are a card of their own.
