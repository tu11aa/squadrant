// Keeping squadrant running, before anything else. Pure: what one run sees, and what it does about it.

/** Runs are a minute apart; a longer gap means the machine slept or was off. */
const GAP_MS = 3 * 60_000;
const SILENT_RUNS = 2;
const RESTARTS = 2;
const LOOP_STARTS = 3;
const LOOP_MS = 5 * 60_000;

export interface KeepSeen {
  now: number;
  /** Is the daemon's job registered in launchd? */
  registered: boolean;
  answers: boolean;
  /** How often launchd has started it. */
  runs?: number;
  /** An update or a restart is under way. */
  busy: boolean;
}

export interface KeepState {
  at: number;
  silent: number;
  /** Restarts made for this occurrence. */
  restarts: number;
  /** The operator was told of this occurrence. */
  told: boolean;
  starts: { at: number; runs: number }[];
}

export type Workaround = "restart" | "tell" | "repaired";

export function keepRunning(was: KeepState | undefined, seen: KeepSeen): { state: KeepState; do: Workaround[]; loop: boolean } {
  const woke = !!was && seen.now - was.at > GAP_MS;
  const s: KeepState = was
    ? { ...was, at: seen.now, ...(woke ? { silent: 0, starts: [] } : {}) }
    : { at: seen.now, silent: 0, restarts: 0, told: false, starts: [] };
  const out: Workaround[] = [];
  s.starts = s.starts.filter((x) => seen.now - x.at <= LOOP_MS);
  if (seen.runs !== undefined) s.starts = [...s.starts, { at: seen.now, runs: seen.runs }];
  // Somebody took it out on purpose, or is at it right now.
  if (!seen.registered || seen.busy) return { state: { ...s, silent: 0 }, do: out, loop: false };

  // What this patrol restarted itself is no sign of a loop.
  const starts = s.starts.length ? s.starts[s.starts.length - 1].runs - s.starts[0].runs - s.restarts : 0;
  const loop = starts >= LOOP_STARTS;

  if (seen.answers && !loop) {
    if (s.restarts > 0) out.push("repaired");
    return { state: { ...s, silent: 0, restarts: 0, told: false }, do: out, loop };
  }
  s.silent = seen.answers ? 0 : s.silent + 1;
  if (loop) {
    if (!s.told) { s.told = true; out.push("tell"); }
  } else if (s.restarts > 0 || s.silent >= SILENT_RUNS) {
    if (s.restarts < RESTARTS) { s.restarts++; out.push("restart"); }
    else if (!s.told) { s.told = true; out.push("tell"); }
  }
  return { state: s, do: out, loop };
}
