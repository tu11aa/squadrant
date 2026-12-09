// #1179: the one captain idle check, shared by captain compact (#1010) and captain restart.
//
// Idle = the agent's own report (#1178 native activity) says the turn is over, AND the pane shows no
// working spinner. A captain with no native report (untracked, or `unknown` after a daemon restart)
// falls back to the pane check alone. An open prompt or a draft is not checked here: whatever is typed
// next (`/compact`, `/exit`) goes through the pane send guard, which defers on a draft, a modal or a
// missing input box (DeferDelivery).
import type { SessionActivity } from "../session-activity.js";

/** A live Claude Code turn shows a working spinner (token counter, "esc to interrupt",
 *  shell-wait hint, elapsed timer). Shared with the startup-surface classifier. */
export const CC_WORKING_RE = /↓\s*[\d.]+\s*k?\s*tokens?\b|esc to interrupt|\bshell still running\b|·\s*\d+\s*shell\b|\(\d+m?\s*\d*s\b/i;

export type IdleVerdict = { idle: true; exited?: "gone" | "ended" } | { idle: false; reason: string };

/** Pure. `activity` is the captain's tracked session (undefined when untracked). */
export function captainIdleVerdict(o: {
  activity?: Pick<SessionActivity, "activity" | "backgroundWork">;
  screen: string | null;
  /** #1246: the in-session module's own session state; when given it is the verdict and the screen is not consulted. */
  module?: { status: "busy" | "waiting" | "idle"; waitingFor?: string };
}): IdleVerdict {
  const a = o.activity;
  if (a?.activity === "gone" || a?.activity === "ended") return { idle: true, exited: a.activity };
  if (o.module) {
    if (o.module.status === "idle") return { idle: true };
    return { idle: false, reason: o.module.status === "busy" ? "module:busy" : `module:waiting:${o.module.waitingFor ?? "?"}` };
  }
  // busy with only background work (a shell/task the turn left running) is an ended turn.
  if (a && a.activity !== "idle" && a.activity !== "unknown" && !(a.activity === "busy" && a.backgroundWork)) {
    return { idle: false, reason: `activity:${a.activity}` };
  }
  if (o.screen == null) return { idle: false, reason: "unreadable" };
  if (CC_WORKING_RE.test(o.screen)) return { idle: false, reason: "turn-in-flight" };
  return { idle: true };
}

/** Consecutive idle polls required before acting — rides out a flicker between tool calls. */
export const CAPTAIN_IDLE_POLLS = 2;
