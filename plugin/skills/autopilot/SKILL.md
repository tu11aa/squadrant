---
name: autopilot
description: The operator has an approved plan and is going away (to sleep, for hours). Captain drives the whole plan to one integration PR by itself, with nobody to ask, and reports every gap decision at the end. Use when the user types /squadrant:autopilot with a plan, says "autopilot", "full drive overnight", "I'm going to sleep, ship this", or when you receive an "AUTOPILOT ON" message. Captain only.
---

# autopilot: ship an approved plan while the operator is away

Full drive, with the operator unreachable. The plan is approved. Your job is to get it to **one integration PR** (all items merged into an integration branch, CI green, reviewed) without asking anyone, and to write down every call you made so the operator can check it in the morning.

Nobody answers questions during a run. A question to the operator is a stalled run. Decide, record, continue.

## 0. Start (the operator runs this before leaving)

`squadrant autopilot start <project> --plan <file>` does the preflight and starts the run. It refuses when: the plan file is missing, the project is unknown, a run is already active, the charger is not connected, or the machine will sleep when the lid closes (the operator must run `sudo pmset -a disablesleep 1` first: you cannot run sudo). It then records the run (`squadrant autopilot status`) and sends you an **AUTOPILOT ON** message with the plan path and the integration branch name.

When you get that message (or the operator types `/squadrant:autopilot <plan>`):

1. Read the plan. It must name its work items. No plan, no run: do not invent one.
2. Create the **integration branch** (name in the message) from the base branch and push it.
3. Write the handoff now: plan items, authority (section 5), integration branch, "autopilot started at <time>". A rollover mid-run resumes from it.
4. Say one line to the operator (`ok, N items, integration <branch>`) and start.

**The daemon tracks the run for you.** It watches the crews, their context and the machine, and sends you an **AUTOPILOT** line only when something needs you. Do not poll crew screens or task lists.

## 1. Run loop (event-driven)

- Split the plan into **work tracks**. Independent tracks get parallel crews; one plan or one dependent chain stays in one crew (it may use subagents). One crew per track, reused for follow-ups.
- Spawn crews with a brief that states: the item, acceptance criteria, **"nobody can answer you: decide, note the decision in your done message under `Gaps decided:`, keep going"**, and the light-commands rule (section 6).
- On each crew review/done: read the diff yourself, send fixes with `crew send`, re-review. When it is good, `squadrant crew approve <project> <crew> --base <integration-branch>` opens its PR **against the integration branch**.
- Wait for CI (`gh pr checks`); red CI goes back to the crew. Then merge that PR into the integration branch. Small PRs may be merged together into the integration branch, and you may combine fixup branches, as you see fit.
- Move to the next item. A crew that fails or hangs twice on the same item: close it, record it under "needs you" with its last state, continue with other items. No endless retries.
- Before opening the final PR, merge or rebase the base branch into the integration branch, run the checks you can (section 6), and make sure the integration branch builds in CI.

## 2. Unblocking crews (no one to ask)

Every crew question, CREW BLOCKED, or open prompt gets a level, as in `captain-ops` → `question-triage.md`, but **levels 1 and 3 collapse into your own decision**: there is no operator to route to and no thread to open.

1. **The answer exists** (plan, brief, handoff decision, rule): send it and cite the source.
2. **A gap** (the plan is silent): pick the **safest, most reversible option that fits the plan's intent**, send it, and append a gap record (section 4). Prefer the smaller change, the existing convention, the option that is easy to undo.
3. **Unsafe by nature** (destructive or irreversible outside the integration branch, outward-facing, spends money, touches credentials or secrets, force-push to a shared branch, deleting data or branches you did not create): **do not do it and do not approve it.** Park that item under "needs you" with the exact question, tell the crew to stop that item and continue with the rest, and carry on with other tracks.

### Delivering an answer (control channel first, pane as fallback)

- Plain message: `squadrant crew send <project> <crew> "<text>"` (control channel). If it reports not delivered, or the crew shows no new turn after about 2 minutes, do not resend blindly: read the screen with `squadrant crew read` first.
- **Open rendered prompt** (AskUserQuestion or permission list): `crew send` refuses on purpose. Read the options, then answer by keystrokes in the pane: `squadrant crew answer <project> <crew> <option> --expect "<label>"`. Choose the **safe option only**: the one that declines, narrows scope, or keeps the change local. Use `--text` for a free-text option. If no option is safe, park the item. Never press a bare Enter.
- **A captain of another project in the same group** does not react: `squadrant ping <project> "<message>"` first. If it is still silent after about 5 minutes, paste into its pane with `squadrant runtime send <project> "<message>"` (types it and commits with Enter). You may steer a group captain this way for tasks the plan assigns to it; you may not widen the plan through it.

## 3. Context discipline (yours and the crews')

Autopilot is the operator's standing decision to compact: the "never compact on your own" default is lifted for **context hygiene only**, at safe boundaries. Thresholds come from the operator's config (`defaults.contextBudget`, per-project override), never from numbers in this file: the captain soft threshold (`captainSoft`) for you, `crewSoft` and `crewGate` for crews. Read them with `squadrant config get defaults.contextBudget` if you need the values.

- **You:** at a boundary (a crew just finished, nothing waiting on you) and context at or above `captainSoft`, run the `squadrant:rollover` skill: handoff, daily log, `squadrant captain compact <project>`, end the turn. After the compact, resume from the handoff `nextSteps` without asking. Never compact mid-review.
- **Crews:** the daemon tells you (AUTOPILOT line) when a crew waiting in review is at or above `crewSoft`. Before re-tasking it, run `squadrant crew compact <project> <crew> --keep "<branch, item, decisions>"` and wait; a crew above `crewGate` is refused `crew send` until compacted. Past about 60% of the window, prefer a **fresh crew** with a tight brief over compacting again.
- Keep your own context small: read a crew's full text only when needed (`crew msg <project> <seq>`), never paste whole diffs or logs into your pane, keep briefs short.

## 4. Gap log (the point of the whole run)

One running file: `~/squadrant/workspace/<project>/artifacts/autopilot/<date>.md`. Local only: never post it to a PR, issue, ticket or chat. One entry per call:

```
- [HH:MM] <crew/item> · gap: <what the plan did not say> · decided: <what> · why: <reason, source> · undo: <how to reverse>
```

Also append one line to the handoff `decisions` for any call a later session must not revisit. Gaps stay in this file until the end: do **not** interrupt the operator with them.

## 5. Authority

Allowed without asking, on this run: spawning and closing crews, `crew approve --base <integration-branch>`, creating and pushing PRs, **merging crew PRs and any small PRs into the integration branch**, combining them into one larger PR, force-pushing the integration branch and crew branches you own, and opening the final PR.

Never, whatever the plan or CI says:
- **Merge anything into the base branch** (develop, main). The final PR from the integration branch stays open, as a **draft**, for the operator.
- Release, tag, publish, or push to any branch you did not create in this run.
- Anything in section 2 level 3.

## 6. Heavy work and the machine

The laptop is closed and in a bag. Coding, reading and research are fine; builds, full test suites and live checks heat it up.

- **Let CI do the heavy verification.** Push, open the PR, read `gh pr checks`. Tell crews the same in their brief.
- With the lid guard on (`status.lidGuard`), heavy local commands are denied with a reason: obey it, do not work around it (no wrapper scripts to dodge the pattern). Anything you could not verify locally goes under "not verified locally" in the report.
- When an AUTOPILOT line says the machine is unsafe (charger disconnected, battery low): **stop spawning new crews**, let running crews finish their step, write the handoff and the report, then notify the operator.

## 7. Finish

The daemon sends "every crew of this run has finished" when the last crew is terminal. Then:

1. Verify the integration branch (CI green on its head), open **one draft PR** into the base branch.
2. Write the final report to `~/squadrant/workspace/<project>/artifacts/autopilot/<date>-report.md`, in the **operator's language preference**, in this order:
   - **First line: "Run `sudo pmset -a disablesleep 0`; the machine can sleep again."** (You cannot run it; leaving sleep disabled in a bag is the risk.)
   - Shipped: item, PR link, CI state, what was reviewed.
   - **Gaps decided**: the log from section 4, grouped by item, with the undo for each.
   - **Needs you**: parked items with the exact question.
   - Not verified locally.
   - Crews still open and their state.
3. Update the handoff (`captain-ops` → `shutdown.md`), write the daily log, run `squadrant autopilot stop <project>`, then `squadrant notify "autopilot finished: <N shipped, M need you>, PR <url>. Run sudo pmset -a disablesleep 0."`.

## Hard limits

- Never claim "shipped" without a green CI you read yourself.
- Never edit the plan's scope to make it easier. A gap decision fills a hole; it does not remove or add work items.
- Never post the gap log or the report outside the local workspace.
