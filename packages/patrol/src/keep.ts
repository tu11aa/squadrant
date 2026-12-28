// Keeping squadrant running, before anything else. Pure: what one run sees, and what it does about it.

/** Runs are a minute apart; a longer gap means the machine slept or was off. */
const GAP_MS = 3 * 60_000;
const SILENT_RUNS = 2;
const RESTARTS = 2;
const LOOP_STARTS = 3;
/** Runs closer than this are one look: somebody asked for one in between. */
const SOON_MS = 45_000;
const LOOP_MS = 5 * 60_000;
/** An update or a restart holds a restart back this long at most. */
const BUSY_MS = 15 * 60_000;
/** Time-outs on a full machine in a row, before it counts as hanging. */
export const OVERLOADED_RUNS = 10;

export interface KeepSeen {
  now: number;
  /** Is the daemon's job registered in launchd? */
  registered: boolean;
  answers: boolean;
  /** How often launchd has started it. */
  runs?: number;
  /** Its last end was asked for (a restart by hand, an update), so it did not crash. */
  asked?: boolean;
  /** An update or a restart is under way. */
  busy: boolean;
  /** No answer in time, although something took the connection. */
  timedOut?: boolean;
  overloaded?: boolean;
  /** The daemon's process, as launchd says. */
  pid?: number;
  /** A timer of this run's own fired late: what it saw of the daemon says nothing. */
  late?: boolean;
}

export interface KeepState {
  at: number;
  silent: number;
  /** Restarts made for this occurrence. */
  restarts: number;
  /** The operator was told of this occurrence. */
  told: boolean;
  /** Starts after an end nobody asked for. */
  starts: { at: number; n: number }[];
  /** What launchd counted at the last look, and whether this patrol restarted it then. */
  runs?: number;
  own?: boolean;
  pid?: number;
  /** Runs in a row in which it was slow on a full machine. */
  slow?: number;
  busySince?: number;
}

export type Workaround = "restart" | "tell" | "repaired" | "slow";

export function keepRunning(was: KeepState | undefined, seen: KeepSeen): { state: KeepState; do: Workaround[]; loop: boolean } {
  const woke = !!was && seen.now - was.at > GAP_MS;
  const s: KeepState = was
    ? { ...was, at: seen.now, ...(woke ? { silent: 0, starts: [], slow: 0, busySince: undefined } : {}) }
    : { at: seen.now, silent: 0, restarts: 0, told: false, starts: [] };
  const out: Workaround[] = [];
  s.starts = s.starts.filter((x) => seen.now - x.at <= LOOP_MS);
  if (seen.runs !== undefined) {
    const n = seen.asked || was?.runs === undefined || woke ? 0 : seen.runs - was.runs - (was.own ? 1 : 0);
    if (n > 0) s.starts = [...s.starts, { at: seen.now, n }];
    s.runs = seen.runs;
    s.own = false;
  }
  s.busySince = seen.busy ? s.busySince ?? seen.now : undefined;
  // Somebody took it out on purpose, or is at it right now.
  if (!seen.registered || (s.busySince !== undefined && seen.now - s.busySince < BUSY_MS)) return { state: { ...s, silent: 0 }, do: out, loop: false };
  if (seen.late) return { state: s, do: out, loop: false };
  const loop = s.starts.reduce((sum, x) => sum + x.n, 0) >= LOOP_STARTS;
  if (!seen.answers && !loop && was && seen.now - was.at < SOON_MS) return { state: { ...s, at: was.at }, do: out, loop };
  // After a restart of ours it is another process, on the same full machine.
  const same = seen.pid !== undefined && (seen.pid === was?.pid || s.restarts > 0);
  s.pid = seen.pid;
  if (!seen.answers && seen.timedOut && seen.overloaded && same) {
    s.slow = (s.slow ?? 0) + 1;
    // A restart does not cure a full machine, and it hurts the crews that run.
    if (s.slow <= OVERLOADED_RUNS) {
      if (s.slow === 1) out.push("slow");
      return { state: { ...s, silent: 0 }, do: out, loop: false };
    }
    s.silent = Math.max(s.silent, SILENT_RUNS - 1);
  } else s.slow = 0;

  if (seen.answers && !loop) {
    if (s.restarts > 0) out.push("repaired");
    return { state: { ...s, silent: 0, restarts: 0, told: false }, do: out, loop };
  }
  s.silent = seen.answers ? 0 : s.silent + 1;
  if (loop) {
    if (!s.told) { s.told = true; out.push("tell"); }
  } else if (s.restarts > 0 || s.silent >= SILENT_RUNS) {
    if (s.restarts < RESTARTS) { s.restarts++; s.slow = 0; s.own = true; out.push("restart"); }
    else if (!s.told) { s.told = true; out.push("tell"); }
  }
  return { state: s, do: out, loop };
}
