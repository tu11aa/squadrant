# Stacked pull requests of a goal (t94)

Status: built. How it works in detail: [reference](../reference.md#stacked-pull-requests-t94).

## Why

In a project where another person merges, a goal stood still between its phases: a card of phase 2 started from the base, which did not have the work of phase 1 yet. Starting it from the branch of phase 1 by hand worked, but its review then read the other card's changes too, a fix on the lower one never reached it, and after the merge it pointed at a branch that was gone.

## Tried on GitHub first

Nine throwaway pull requests with `gh stack` 0.2.1, before anything was built:

| Question | Answer |
|---|---|
| Does `gh stack link` keep drafts and set the base? | Yes, and running it twice is safe |
| Can the lower one go in when its fix was merged up, not rebased? | Yes, with a merge commit and with a squash |
| What happens to the upper one then? | It points at the base. When its rebase has no conflict, GitHub also rebases the branch and pushes it by force; else it stays as it is |
| After a squash that GitHub could not rebase over? | The upper one conflicts and shows the lower one's changes again, until it merged the commit before the squash and then the squash with `-s ours` |
| `gh pr merge` in a stack? | Refused; the button or `gh stack merge` |

## Decisions

| Decision | Instead of |
|---|---|
| **The switch is the step itself,** marked `stack: true`, as the review step is | a setting beside a step: two places that can disagree |
| **What a card builds on is computed when it starts,** from the plan and the records, and then kept on it | a dependency that somebody writes down |
| **A stack is one line.** Two cards side by side hold a later one, which says why | squadrant merging one finished branch into the other, which then needs its checks and its review again |
| **`check.base` stays the base;** the branch below is looked up where something is compared | a base that changes its meaning, in every place that reads it |
| **The session of the upper card merges a fix up,** with verify | the daemon, without anybody checking that both still work together |
| **A card that is done comes back by itself,** the "done" stands and Done does not run twice | a warning, and the operator reopening each |
| **An upper card never merges the base** while the one below is open; it gets it through that one | the base in every branch of the stack: the review would show other people's changes |
| **Merges only.** Also when GitHub wrote the branch anew, the session merges that in | a reset: the commit that was reviewed last would be gone and the whole diff read again |
| **A change below is no failure:** it does not count toward the three tries | the count of a failed step, after which the operator is called |
| **Before a squash is taken in as "ours", the card below as it was merged is in the branch** | trusting that it is: a fix that the upper card never saw would be taken out of the base again |
| **A card in the backlog holds no place in the stack,** and goes on top of whoever took it, also when the card below both is merged by then | the goal standing still for a card whose turn has not come |
| **A follow-up goes onto its own pull request** while that is open | a card on top of the stack for a bug at its bottom |

## Not here

- Marking ready and merging: they stay with the operator and whoever merges.
- Another order of the open pull requests in a stack that exists, and a stack across repositories.
- A `done:` list that merges with `gh pr merge`.
- `crew diff` still compares with the project's base, so for a stacked card it also shows what is below it.
