# Planner: Manual, Patrol, Automatic

Date: 2026-12-27. Status: built, Manual by default. Builds on the [commander](2026-12-24-commander-design.md), the [board](2026-12-24-planner-board-design.md), goals in phases (#1342) and the steps before review and at Done (#1357).
How it works: [reference](../reference.md#the-mode-who-decides). Picture: the scenes "a night without you" and "a patrol" of the [commander diagram](../diagrams/2026-12-24-commander.html).

## Why

Three things wait for the operator's word: a ready plan, the next phase of a goal, and "done". While they are away, finished work waits for hours. Work also hangs without anybody noticing: a session that stopped, a message that never arrived. The operator wants to name what should be finished, walk away, and read later what was done and decided.

It has failed when one of these is true, even if it works: an automatic decision is recorded as the operator's word; a quiet run costs tokens or ends with somebody's session; looking for hanging work makes the daemon hang; a plan nobody looked at overloads the machine; anything differs on Manual.

## Shape

| Part | Where |
|---|---|
| What is decided: rules without a side effect | `planner/automatic.ts` |
| Carrying it out: the run, the cap, pauses, the wait for a go, goal check | `planner/auto-run.ts` |
| Hanging work: what is a finding, what a script does first | `planner/patrol.ts`; when it runs and what follows: `patrol-run.ts`; the looking, a process of its own: `cli/src/lib/planner-patrol.ts` |
| The review by a fresh agent | `planner/review.ts`, `cli/src/lib/task-review.ts` (`squadrant task review`) |
| What the live check of a whole goal found (t67) | `planner/goal-live.ts` |
| The review of a plan before it is accepted (t57) | `planner/plan-review.ts`, the same CLI file (`task _review-plan`) |
| Merged, in a build, running here (t57) | `planner/where.ts` |
| The report, as a file and as data | `planner/report.ts`; the runs that are kept: `auto-run.ts`, `store.ts`; on the page: `web/src/planner/client-report.ts` |
| Settings and `done.yaml` from the board | `planner/settings.ts`, `review-step.ts`, `web/src/planner/client-auto.ts` |
| Keeping the machine awake | `planner/power.ts` |

## Decisions

| Decision | Instead of |
|---|---|
| The daemon decides, by rule, through the same door, as `via: "automatic"` | the commander driving on every event: it pays its whole context each time, the run dies with its session, and a relayed approval can be refused. A captain per goal: its context fills, and hard cards lose a captain of their own |
| Agents only at the edges: the card's own session, the planning agent, the reviewer, the commander for what a patrol could not solve | an agent that watches |
| "Done" is what the project's `done.yaml` says. No setting beside it | a second switch "automatic may say done", which could disagree with the file |
| Automatic needs a step marked `review: true` before review, and goes back to Patrol when the file loses it | trusting that somebody added one |
| A plan is accepted only after a fresh agent read it (t57). Turned down, it goes back to its session with the findings; the third time in a row, or when the card says that the operator must see it, the card is parked | accepting every plan at once: in the first run one was accepted within a second, read by nobody |
| The live check of a goal is a card of its own, made when all its cards are done, on a crew (t57) | a subagent of the commander: it only reads, and dies with its session. Only the live checks of the single cards: they never saw the cards together |
| That live check has a result of its own, given by its session: holds, partly, does not hold; not made when it was skipped (t67). It is about the "done when" lines only | reading it out of the text, or out of failed checks in `review.json`: two real checks held on every line and had failed checks for other defects, which are cards |
| The goal check waits for that result, and is asked again when the live check is made again (t67) | asking early and again later: the first answer is read without the result and thrown away |
| A plan review without an answer after 21 minutes counts as one without an answer, whatever its process does (t67) | waiting for the process or for a restart: a card said for good that its plan was in review |
| Merged, built and running are looked up in git and on the machine, and shown (t57) | an agent's "met", which says nothing about what the operator has in front of them; waiting for a release before a goal counts as over |
| A session takes its own recommended option and records it (`report.decided`). Only what cannot be undone, or lies outside the task, waits (`mustWait`) | waiting for every choice; deciding without a trace |
| In Automatic the next phase starts when the phase is **done**; on Manual finished is enough (#1342) | one rule for both: nobody is there to merge in the order the plan wants |
| Only starting is limited to the active goal; cards at work are decided for in every goal that may go | deciding only for the active goal: answering a parked card in the morning would stop the cards of the next goal halfway |
| A card that needs a person is parked and holds the later phases of its goal, not the cards beside it or the next goal | a run that stops at the first question |
| What the operator does with a parked card, or types in its tab, takes it up again | a second switch per card |
| A planned goal waits 15 minutes for the go. Then a **safer plan** runs: one card at a time, sure cards first and to done, unsure ones last, built and reviewed but not pushed | hanging until morning, or running a plan nobody saw at full width |
| The planning agent writes both plans | the daemon guessing which card builds on which |
| The patrol looks in a sub-process with a time limit, and each finding is checked against the records again before anything is done | looking inside the daemon |
| Scripts repair first, at most twice per card and cause; the commander hears of the rest once; what still hangs after that is parked | waking an agent for each finding; leaving a card that holds the run for good |
| A large, idle commander is compacted before a patrol wakes it, and gets the message either way | paying for its whole context at each wake; losing the message to a compact that fails |
| The commander may turn a dialog down, never grant one | an agent approving what another agent asks |
| One session cap for the machine, over all projects | one per project: the overload is the machine's |
| Trouble with the model API pauses new starts for 30 minutes | using up every retry on a usage limit |
| A report lists the goals its run was for: touched by automatic mode while it lasted, or with a go and still open (t63) | every goal that ever had a go: a goal finished in the morning stood in the report of the evening |
| Each run's report is saved as data when the run ends and kept for 30 days; after that only what came of the run is added: a card done, a verdict, where the work is (t63) | computing an old run from today's records: its cards have moved on; reading the old report files back: they are text |
| Only the operator marks a goal reached; the door refuses it from the daemon (t57). The checks are evidence beside the button | closing the place where the operator reads the report |

## Not here

- A closed lid, and any system but macOS for keeping the machine awake.
- Keeping tickets and cards in step.
- A project without the commander.
- The commander and its subagents are Claude sessions, as before. The rules, the patrol and the review work for every agent.
