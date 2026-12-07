---
name: restart
description: Restart this captain into a new session (new system prompt, e.g. after operator style or profile edits) — queue the restart first (delivery is held from then on), write the handoff and daily log, end the turn; squadrant relaunches only this captain in its own tab (crews and side tabs keep running) and the new session resumes from the handoff. Use when the user types /squadrant:restart (or /squadrant:rs) or asks to restart / relaunch this captain fresh. Pass --fresh only to relaunch the whole workspace.
---

# restart — queue → handoff → daily log → end the turn

Run once; the operator walks away. The daemon does the restart: it holds messages to you from the moment you queue it, waits until your turn has ended and no prompt is open, stops this session (`/exit`), and types the launch command into this same tab. Crews, side sessions and the other tabs keep running. The new session reads the handoff in its startup checklist.

**Restart vs rollover:** restart = new session, new system prompt (operator style, profile, template changes take effect). Rollover (`/squadrant:rollover`) = same session, compacted.

**Quick vs fresh:** quick (the default) relaunches only this captain inside its tab. `--fresh` closes the whole captain workspace and launches it again; it also closes the crew and side tabs in it. Use `--fresh` only when the operator asks for it or the workspace itself is broken.

## Steps (in order)

1. **Queue the restart first:**
   ```bash
   squadrant captain restart {project} --focus
   ```
   Add `--fresh` only for a whole-workspace restart (see above). Drop `--focus` when the operator is not watching this workspace. It returns immediately. From now on messages to you wait in the mailbox and reach the new session, so the handoff you write next misses nothing. A second request while one is in progress is answered "already in progress", which is fine.
2. **Write a specific handoff** with `~/.config/squadrant/scripts/write-handoff.sh "{project}" '{…}'`. Same rules as rollover (`captain-ops` → `shutdown.md`): read the current handoff first, drop verified-done items, merge duplicates, keep open items and the decisions (including `[thread …]` lines) that still govern open work, move settled decisions to `artifacts/decision-log.md` and non-actionable items to `artifacts/backlog.md`. Be concrete: `currentState` says what is in flight and where; `nextSteps` is the first actions to take, with PR/issue/crew ids; `decisions` lists what still governs open work and must not be revisited. Do not run `read-handoff.sh`: it would archive the file before the new session reads it.
3. **Write today's daily log** with the `squadrant:daily-log` skill.
4. **End the turn with one short line** in the operator's language (e.g. that the handoff and log are written and the captain is restarting). Do nothing else: a running turn or an open prompt delays the restart. If you are not idle within 10 min the daemon gives up, lifts the hold and tells you and the operator; nothing is restarted.

If the relaunch fails, messages stay held, `squadrant status` shows `restart-failed` and the operator is told; running `squadrant captain restart {project}` again after the fix skips the stop step.
