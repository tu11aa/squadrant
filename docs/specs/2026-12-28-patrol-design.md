# Patrol: find faults in squadrant and heal them

Date: 2026-12-28. Status: accepted. Parts 1 and 2 are built. Issue #1371, epic #1375.

## Why

The operator should not spend time telling agents to fix squadrant. Today a fault costs that time three times: somebody has to notice it, dig for the cause, and wait for a release. Failures have no common place; many are swallowed; a daemon that crash-loops alerts nobody.

## Goals

1. Every fault of squadrant ends up in one list, also the silent ones, without duplicates.
2. A fault with a known cause and a safe fix is fixed, merged and running without a word from the operator.
3. The operator is asked only when the cause is unknown or the fix is dangerous.
4. squadrant keeps running meanwhile: a restart or the last good build first, the fix after.

Not goals: faults in the code of other projects; old bug tickets; a Logs or Config page; a registration contract for modules (#1376).

It fails, even when it works, if: a quiet day costs tokens; Patrol goes down with what it watches, or a bad fix leaves the machine without a daemon; logs or names of other projects end up in a ticket; one fault gets two tickets or the same fix is tried again and again; something Patrol decided is recorded as the operator's word.

## Decisions

- Two planner modes, Manual and Automatic. Patrol is a switch of its own, on by default, in both. Automatic needs it on.
- Patrol is its own package with its own tab, and covers every failure in squadrant.
- A script collects; each fault gets its own healer session. Nothing runs all the time. Logs stay on the machine.
- The script runs outside the daemon (a launchd job, every minute), so that it sees a daemon that is down.
- Before a ticket: look for an existing one, gather evidence, find the cause. No cause: say so and fix nothing.

## Collecting

`reportFault` in `shared` writes one file into the inbox. It needs no daemon and never throws. Each run reads the inbox, the planner's failure events, the incidents and new lines of the daemon log, asks whether the daemon answers, and every 30 minutes looks for hanging work.

Not a fault: the machine asleep or offline, the model API, rate limits, a feature that is off, a wrong argument, a red test. A crash, a lost message, a lost report, a step that broke or a card that is stuck counts at once; anything else at the third time within 24 hours. A fingerprint (module, kind of error, place in the code, without ids, paths and numbers) keeps one record per problem.

A gate or a step that says no to the work is no fault: its session solves it, and it stays in the card's history (2026-12-30). A fault is a card that is stuck or that automatic mode parked, a failure its session never heard of, and a step that breaks by itself. The daemon says on the event whether a step said no or broke, because only the place where it happens knows; a list of words in Patrol was wrong both ways. The same refusal on 3 different cards within 7 days is "worth a look", a state of its own: it points at our instructions or the gate.

## Keeping squadrant running

| Seen | Workaround |
|---|---|
| The daemon does not answer in two runs in a row | restart it |
| Three starts in five minutes, or the restart did not help, after an update in the last 24 hours | put the build back that ran before (part 4) |
| A session is gone, a step failed, a message was not delivered | reopen, retry, send again |

If that does not help, the operator gets a notice that does not go through the daemon. At most two restarts per occurrence. A daemon that is not registered, a sleeping machine and an update under way (15 minutes at most) are left alone.

Slow is not down: on a machine loaded above 2 per core, a time-out from the same process is recorded and not restarted, for 10 runs. A run that was itself late says nothing about the daemon.

## Healing one fault (part 2)

A card and a healer session in its own worktree. Evidence, the same problem elsewhere, the cause with file and line, a ticket with cleaned evidence, a plan with a safe or dangerous verdict. Safe: build, verify, live check, review, merge. Patrol accepts plans and says done only for cards it made, as "Patrol". One healer at work, five a day, two attempts.

**Dangerous** (one is enough; waits for the operator): deletes or rewrites what the operator made or needs; changes who may approve or allow something; touches how Patrol decides, updates or starts the daemon; publishes, releases, force-pushes, spends money or handles secrets; changes how something is meant to work; adds a dependency; no test proves the fix; more than 300 changed lines without tests.

## The switch, the tab, the agents

One switch for the machine. Off: nothing is collected, healed or updated; a project on Automatic goes to Manual after a confirmation. The tab has Faults and Settings, "Run now", a search over all days (newest 50) and a range of 30 days at most. CLI for every agent; MCP tools `patrol_status` and `patrol_do`. Another project's evidence is not shown to an agent.

## Parts

| Part | What |
|---|---|
| 1 | The package, the switch and two modes, `reportFault` and the sources, fingerprints, the launchd job with restart, reopen, retry, resend, the tab |
| 2 | The healer, up to the merge, and the report |
| 3 | Every module and every place that swallows an error reports it or says why it is harmless |
| 4 | Updating this machine, the job's own copy of the build, taking a build back |
| 5 | `heal`, the status observer and the watchdog's alarms move into Patrol |

## Part 1 as built

- `@squadrant/patrol` imports `shared` only; the CLI host hands in the daemon, launchd, records and mailbox.
- Hanging cards are looked for by the run and checked and repaired by the daemon, so the planner's records keep one writer.
- How it behaves in detail: [reference](../reference.md#patrol).

## Part 2 as built (2026-12-30)

- The daemon heals, the run only collects: `heal.ts` ticks before automatic mode and before the notices. The rules (which fault is next, the dangerous list, what must not leave the machine, the brief, the report) are pure functions in `@squadrant/patrol`.
- Two records per fault with one writer each: the fault (the run) and its healing (the daemon). What a reader sees is computed from both.
- What `via: patrol` may do is held in the door, not in the part that heals: accept a plan that its healer calls safe, and say done when verify, the look at the changed files and the reviewer agree. A reviewer who does not say "safe" said no.
- The card's title has no words of the fault, because the branch name is public. The check for private text stands before the ticket and before the first step that pushes, over every commit.
- Five a day counts every healer that started, also one that found "no fault": with an exception, a run of false alarms could start any number of sessions.
- The dangerous list names files with their rule, and any source file that nobody put on the plain list asks too. Three reviews in a row found another file that approves something and was missing: a list of what is dangerous is never complete.
- A card that is stuck or was parked gets no healer by itself: the operator is asked on that card already.
- A fault is joined only to a card that somebody works on. One in the backlog would close the fault and nobody would be asked (found by the live check of the goal).
- A plan of a healer is not read by a second agent; the finished work is checked twice.
- [Reference](../reference.md#healing-a-fault).

## Part 3 as built

- Every handler that catches an error tells it or carries `harmless: <why>`; the test run finds new ones with the TypeScript parser. A list of allowed files or counts was not taken: it says nothing about the reason, and goes stale.
- A report says itself when it counts (`first` true, left out, false) and that its call left this Mac (`outside`). Outages are dropped in the run, in one place, and only for such calls: a daemon that crashed on `ECONNRESET` still crashed.
- A request that got no answer is known by how Go writes it, not by a list of reasons, which is never complete (2027-01-02, `unexpected EOF`). A reason that is not on the list of known outages is "worth a look" and not dropped: a certificate that is not accepted is no fault of squadrant, but somebody has to see it. No healer and no ticket.
- What can only be told once (per process, day or outage) counts at the first time, or it never would.
- Lines of the log that repeat are counted by two fixed numbers, a repair 20 and any other line 500 times in 24 hours. They fit a real log of 70 days, where the most frequent ordinary line comes 129 times a day; statistics would add nothing.
- An entry under `projects` that is no project is left out in memory and stays in the file: it is the operator's to repair.

## Part 4 as built (2026-12-30)

- The decision is pure (`packages/patrol/src/update.ts`) and made in Patrol's run; the installing is `squadrant update --develop --auto` in a process of its own, because the run ends after two minutes at most and the update restarts the daemon.
- **The folder is swapped, not installed over.** `npm i -g` over the live package leaves it without files for 0.15 to 0.35 s and without its command for about 0.5 s (three runs), in which every hook of a live session fails. A swap is two renames, 0.11 ms (at most 0.18 ms in 200 swaps). It works for npm only: with pnpm and yarn the version is in the path.
- **"Does it change the daemon?" is a comparison of bytes.** Two builds of the same source in two folders gave the same `squadrantd.js`, also with another CLI and another README. The version is not in that file. Other versions of the packages it loads count as a change too.
- **The build before is kept as a folder**, not as a package: going back must not need npm, a network or a build that works.
- **A crew that only waits for its review does not hold an update back.** Tried under a restart with claude, codex and opencode (30 and 31 December 2026); a codex thread is attached again when a message for it arrives. Counted from 22 to 29 December: with that rule 36 to 90 % of a day had no live crew, and every day had a free stretch of seven hours or more. Counting every open tab there was almost no free moment.
- **Patrol's copy is taken over late**: after ten good minutes and a trial in an empty state. The bundle has every package in it, or the copy would only run beside the package it is meant to outlive.
- After a take back the count of crashes begins anew, so that a build before that crashes too is told, and nothing older is tried.
- The daemon that runs on through an update counts as the installed build when its file is the same: a merged fix in it is "here". A fix whose build is taken back is "merged" again.
- [Reference](../reference.md#this-mac-follows-develop), [diagram](../diagrams/2026-12-30-patrol-updates.html).

## Part 5 as built (2026-12-30)

- Moved with their tests: `health.ts`, `health-view.ts`, `heal-command.ts`, `status-observer.ts`, `suspensions.ts` (the observer reads it), `probe-error.ts`, `exit-marker.ts`, `down-notice.ts`. No file under `<stateRoot>` changed its place or form. What reaches out (launchd, the socket, Claude's sessions, the mailboxes) is handed in, as this package imports `shared` only.
- **The sweep sends no alarm.** `CREW STALLED` with its escalation, `CREW QUIET`, `CREW OVERTIME` and `CREW BLOCKED REMINDER` are gone, with their events, fields and limits. Its repairs stay, and so do the messages that say what a repair did (`CREW TIMEOUT`, `CREW UNDELIVERED`, `CREW FIRST-TURN AUTO-RESENT`) and `CREW HELD-LONG`, which nobody else tells.
- `stalled` stays as a mark for the board: the rules for hanging work read it.
- **One gap was closed.** A crew with a card that asked its own captain and got no answer was seen by the reminder only: the captain counted as waiting for its crew, the crew as asked. Such a captain now counts as one that ended its turn without a report, and is told which crew asked what.
- With Patrol off nobody tells of a crew that hangs. That is the price of one place for it.
- The Health page (#1279) is not part of this.
- [Reference](../reference.md#who-tells-that-a-crew-hangs).
