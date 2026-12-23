// src/control/watchdog.ts
import type { TaskRecord } from "@squadrant/shared";

/**
 * #354: how long an interactive tool call may be in flight before it is treated
 * as hung. Deliberately generous (much larger than the 5-min heartbeat budget)
 * so a legitimately long tool — a multi-minute test suite, a big build, a slow
 * git/network op — does NOT trip it: those are real, recoverable work, and the
 * matching PostToolUse auto-clears the warn the instant it returns. Only a tool
 * that produces no result for this long is suspicious enough to surface as
 * "possibly hung". Default 10 min; tune via evaluateStall's `toolStallMs`.
 */
export const TOOL_STALL_BUDGET_MS = 10 * 60 * 1000;

/**
 * #594a: how long a registered background Monitor watch may sit outstanding
 * before the daemon gives up on the exemption and treats it as abandoned.
 * #961: equal to the highest timeout_ms the Monitor tool accepts (1h), so past
 * it the watch has expired for certain — the marker is dropped, never stalled.
 * Deliberately generous — well above Monitor's own documented max timeout_ms
 * (1h) for a non-persistent watch — so a legitimate long CI/deploy poll is
 * never false-stalled mid-watch. This is a backstop, not the primary fix: it
 * exists only so a crew that armed a Monitor once and then went genuinely
 * silent forever doesn't suppress real idle detection permanently.
 */
export const MONITOR_STALL_BUDGET_MS = 60 * 60 * 1000;

/**
 * Pure. Returns a stalled-transitioned record if a `working` task is genuinely
 * stuck at time `now` (epoch ms), else null. No I/O, no clock. #354 splits the
 * old single wall-clock timeout by what we can actually prove:
 *
 *  - headless → 'stalled' once quiet past the heartbeat budget. A batch child
 *    that stops emitting stdout is stuck; there is no captain turn to await.
 *  - interactive WITH a tool in flight (pendingTool) → 'stalled' once that tool
 *    has been outstanding past `toolStallMs`. A PreToolUse with no matching
 *    PostToolUse is a hung tool call (we know which tool). Recoverable: the next
 *    PostToolUse recovers it to `working` (state-machine / recoverStall).
 *  - interactive with NO tool in flight but a Monitor armed (pendingMonitor) →
 *    once that watch has been outstanding past `monitorStallMs` it has expired
 *    (#961): the marker is dropped and the record stays 'working' (or goes to
 *    'awaiting-input' if a turn-end was vetoed by it). Never 'stalled'.
 *  - interactive with neither in flight → null. A quiet thinking turn is alive,
 *    not stalled and NOT awaiting-input (the turn never ended — real CREW IDLE
 *    comes only from the Stop hook). The daemon sweep surfaces this as a
 *    distinct, non-alarming CREW QUIET notify instead (#354), keeping the crew
 *    `working`. This replaces the old wall-clock → 'awaiting-input' flip, which
 *    mislabeled deep-thinking crews as "awaiting your input".
 *
 * This function never produces `failed` directly. #542 NARROW EXCEPTION: a
 * pendingTool past `toolStallMs` normally stalls, but if `rec.lastEvent` is
 * already "task.turn.completed" — a genuine Stop hook fired after this tool
 * window opened, and the #492 veto (state-machine.ts) merely deferred acting
 * on it because pendingTool looked fresh at the time — that Stop is positive
 * proof the crew is idle, not hung (a dropped/never-forwarded PostToolUse is
 * far likelier than a tool still running this long). Recover straight to
 * 'awaiting-input' instead of sounding a false CREW STALLED.
 */
export function evaluateStall(
  rec: TaskRecord,
  now: number,
  toolStallMs: number = TOOL_STALL_BUDGET_MS,
  monitorStallMs: number = MONITOR_STALL_BUDGET_MS,
  // #1112: awake time between two instants (wall time minus machine suspensions).
  // Defaults to plain wall time so existing callers and pure tests are unchanged.
  elapsed: (from: number, to: number) => number = (from, to) => to - from,
): TaskRecord | null {
  if (rec.state !== "working") return null;
  if (rec.mode === "interactive") {
    // A hung tool call takes priority over a registered Monitor watch.
    if (rec.pendingTool) {
      if (elapsed(rec.pendingTool.since, now) <= toolStallMs) return null;
      // #542: a Stop already arrived and was vetoed for looking premature —
      // now that the window has outlived the stall budget, trust it.
      if (rec.lastEvent === "task.turn.completed") {
        return {
          ...rec,
          state: "awaiting-input",
          pendingTool: undefined,
          pendingMonitor: undefined,
          lastEvent: "watchdog.tool-stall-recovered",
        };
      }
      return { ...rec, state: "stalled", lastEvent: "watchdog.tool-stall" };
    }
    if (rec.pendingMonitor) {
      if (elapsed(rec.pendingMonitor.since, now) <= monitorStallMs) return null;
      // #961: no Monitor outlives its own timeout (at most MONITOR_STALL_BUDGET_MS),
      // so the watch is over, not hung. Drop the marker instead of stalling — a
      // stall here re-fired "still running Monitor ~Nmin" for a watch long gone.
      // A turn-end the marker vetoed (#594a) is now trusted, as in #542.
      if (rec.lastEvent === "task.turn.completed") {
        return { ...rec, state: "awaiting-input", pendingMonitor: undefined, lastEvent: "watchdog.monitor-expired" };
      }
      return { ...rec, pendingMonitor: undefined, lastEvent: "watchdog.monitor-expired" };
    }
    // Neither a hung tool nor a Monitor watch — a quiet thinking turn is alive
    // and handled by the sweep's CREW QUIET path.
    return null;
  }
  // headless: key off the latest attempt's lastHeartbeatAt so a stale event from
  // a dead prior attempt cannot refresh the liveness clock of the new dispatch (#89).
  const liveness = rec.attempts.at(-1)?.lastHeartbeatAt ?? rec.lastHeartbeat;
  if (elapsed(liveness, now) <= rec.heartbeatBudgetMs) return null;
  return { ...rec, state: "stalled", lastEvent: "watchdog.stall" };
}

/**
 * Pure. A stalled task that receives liveness returns to working.
 *
 * WARNING: this does NOT check heartbeat freshness — it returns a recovered
 * record for ANY stalled task. Callers MUST guard with
 * `now - rec.lastHeartbeat <= rec.heartbeatBudgetMs` before applying the
 * result, or a permanently-stale task will be falsely revived.
 */
export function recoverStall(rec: TaskRecord, now: number): TaskRecord | null {
  if (rec.state !== "stalled") return null;
  // #354/#594a: clear any hung-tool or stale-Monitor marker on recovery so a
  // recovered crew never carries either into its next quiet window.
  return { ...rec, state: "working", lastHeartbeat: now, lastEvent: "watchdog.recover", pendingTool: undefined, pendingMonitor: undefined };
}
