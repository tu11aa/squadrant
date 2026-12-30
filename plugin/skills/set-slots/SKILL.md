---
name: set-slots
description: Show or change the test slots - how many heavy commands (tests, builds) run at once on this machine, and which project goes first. Use when the operator says "give web high priority", "more test slots", "turn the test queue off", or asks what the machine is waiting for.
---

# squadrant:set-slots: test slots and priority

Tests and builds of all sessions wait for one of a few slots, so that they do not overload the machine.

**Change a setting only when the operator asked for it.** An agent never gives its own project a higher priority, more slots, or turns the queue off because it is waiting.

## Look

```bash
squadrant slots
```

Shows what runs, what waits and in which order, and the settings.

## Change

```bash
squadrant slots set --priority web=high docs=low
squadrant slots set --slots 3
squadrant slots set --workers 2
squadrant slots set --mode off
```

- **Priority:** `high`, `normal` or `low` for each project; every project starts at `normal`. A higher level goes first. The highest level that is set may use every slot, and all projects below it share one. A command that has waited 10 minutes goes next, whatever its level.
- **Slots:** heavy commands at once, 1 to 8 (2). **Workers:** for a vitest that is called directly, 1 to 16 (4).
- **Mode `off`:** heavy commands start at once.

It is for the whole machine. Commands that wait already follow the change; a running one is never stopped. Tell the operator the new line that the command prints.

## When your own command had to wait

Exit code 75 means that no slot was free for 90 seconds and the command did **not** run. Run it again in the background with `SQUADRANT_SLOT_WAIT=0` in front, for example `SQUADRANT_SLOT_WAIT=0 pnpm test`. Do not call the tool by its path to get around the queue.
