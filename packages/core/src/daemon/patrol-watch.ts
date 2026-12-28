// Patrol watches, the daemon watches Patrol: no run for 10 awake minutes, and the daemon starts it once more.
import { readRunState, watchPatrol } from "@squadrant/patrol";
import { reportFault } from "@squadrant/shared";

/** A longer gap between two ticks means the machine slept. */
const SLEPT_MS = 5 * 60_000;

export interface PatrolWatchDeps {
  stateRoot: string;
  now(): number;
  on(): boolean;
  /** At each tick while it is off. */
  off?(): void;
  /** Is Patrol's job in launchd? One that is not was taken out, and stays out. */
  registered(): boolean;
  start(): void;
  lastRunAt?(): number | undefined;
}

export function createPatrolWatch(d: PatrolWatchDeps) {
  let awakeSince = 0, last = 0;
  let startedFor: number | undefined;
  return {
    tick(): void {
      const now = d.now();
      if (!last || now - last > SLEPT_MS) awakeSince = now;
      last = now;
      const lastRunAt = d.lastRunAt ? d.lastRunAt() : readRunState(d.stateRoot)?.at;
      if (!d.on()) return d.off?.();
      if (!watchPatrol({ lastRunAt, awakeSince, now, startedFor }) || !d.registered()) return;
      startedFor = lastRunAt ?? 0;
      reportFault({ area: "patrol", what: "Patrol did not run for 10 minutes; the daemon started it", first: true }, { stateRoot: d.stateRoot });
      d.start();
    },
  };
}
