// #890: when captain delivery recovers (reconnect, relaunch, unstick) the
// pending mailbox backlog used to replay one entry at a time, in seq order, as
// if every event were fresh — hours-old CREW IDLE/REVIEW for a crew that
// had since finished, an obsolete DELIVERY STUCK alert, an old CREW DONE.
// coalesceBacklog looks at the whole pending backlog at once and decides, per
// entry, whether it still says something true:
//   - superseded transients are dropped (a newer event for the same task is
//     queued behind them);
//   - entries for a task that has since gone terminal are annotated (or, for
//     pure transients, dropped);
//   - entries older than STALE_ALERT_THRESHOLD_MS carry `payload.stale` (header field `stale: <age>`);
//   - a blocked reminder (#997, left by a daemon from before Patrol took hangs over)
//     for a task no longer blocked is dropped;
//   - daemon DELIVERY STUCK self-alerts are dropped: the loop only reaches one
//     after the entry it was about has been acked, so it is no longer true.
// Must-deliver kinds (#474/#531) are never dropped — at most annotated.
import { TERMINAL_STATES, type TaskState } from "@squadrant/shared";
import type { MailboxEntry } from "../mailbox.js";
import { classifyTurnEnd } from "./captain-noise.js";

/** How long after generation a mailbox entry may sit before delivery must
 *  flag it as stale rather than let it read as current. */
export const STALE_ALERT_THRESHOLD_MS = 60 * 60 * 1000;

/** Returns the age in two units (`1h 59m`, `1d 23h`) when `deliveredAtMs` is more than
 *  STALE_ALERT_THRESHOLD_MS after `generatedAtMs`, else null. Rendered as the header
 *  field `stale: <age>`. Pure — callers decide which entries/kinds this applies to. */
export function staleAge(generatedAtMs: number, deliveredAtMs: number): string | null {
  const ageMs = deliveredAtMs - generatedAtMs;
  if (ageMs <= STALE_ALERT_THRESHOLD_MS) return null;
  const minutes = Math.round(ageMs / 60_000);
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ${minutes % 60}m` : `${Math.floor(hours / 24)}d ${hours % 24}h`;
}

export type BacklogDecision =
  | { action: "deliver"; entry: MailboxEntry }
  | { action: "skip"; entry: MailboxEntry; reason: "superseded" | "task-terminal" | "moot-stuck-alert" | "moot-reminder" };

// Transient kinds that any newer event for the same task makes moot.
const TRANSIENT_KINDS = new Set(["task.quiet", "task.turn.completed"]);
// Kind → the terminal state it announces.
const TERMINAL_EVENT_STATE: Record<string, TaskState> = {
  "task.done": "done", "task.failed": "failed", "task.cancelled": "cancelled",
};
// The STUCK_ALERT_TEXT family in delivery-loop.ts.
const STUCK_ALERT_RE = /^⚠️ (DELIVERY STUCK|CAPTAIN NOT DELIVERABLE)/;

// #1017: an addressed turn-end carries the crew's words for the captain — never a
// droppable transient, however many events queue behind it.
function isTransient(entry: MailboxEntry): boolean {
  if (!TRANSIENT_KINDS.has(entry.kind)) return false;
  if (entry.kind !== "task.turn.completed") return true;
  return entry.payload?.reply !== true && classifyTurnEnd(entry.payload?.lastMessage as string | undefined) !== "addressed";
}

/** Pure. Returns one decision per input entry, in input order. Never mutates
 *  the entries — annotated messages are returned on copies. */
export function coalesceBacklog(
  entries: MailboxEntry[],
  opts: { now: number; taskState: (taskId: string) => TaskState | undefined },
): BacklogDecision[] {
  // Kinds still queued AFTER each position, per task — walk backwards.
  const laterKinds = new Map<string, Set<string>>();
  const decisions: BacklogDecision[] = new Array(entries.length);
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    decisions[i] = decide(entry, entry.taskId ? laterKinds.get(entry.taskId) : undefined, opts);
    if (entry.taskId) {
      let s = laterKinds.get(entry.taskId);
      if (!s) { s = new Set(); laterKinds.set(entry.taskId, s); }
      s.add(entry.kind);
    }
  }
  return decisions;
}

/** The age rides on the entry payload; the delivery frame renders it as a header field. */
function withStale(entry: MailboxEntry, stale: string): MailboxEntry {
  return { ...entry, payload: { ...entry.payload, stale } };
}

function decide(
  entry: MailboxEntry,
  later: Set<string> | undefined,
  opts: { now: number; taskState: (taskId: string) => TaskState | undefined },
): BacklogDecision {
  if (entry.kind === "captain.message") {
    if (entry.payload?.source !== "daemon" || !entry.message) return { action: "deliver", entry };
    if (STUCK_ALERT_RE.test(entry.message)) return { action: "skip", entry, reason: "moot-stuck-alert" };
    // #744: a daemon message that sat in the mailbox reads as stale, not current.
    const stale = staleAge(Date.parse(entry.ts), opts.now);
    return { action: "deliver", entry: stale ? withStale(entry, stale) : entry };
  }

  if (later) {
    if (isTransient(entry)) return { action: "skip", entry, reason: "superseded" };
    if (entry.kind === "task.review" && (later.has("task.review") || Object.keys(TERMINAL_EVENT_STATE).some((k) => later.has(k)))) {
      return { action: "skip", entry, reason: "superseded" };
    }
  }

  const state = entry.taskId ? opts.taskState(entry.taskId) : undefined;
  // #997: a CREW BLOCKED REMINDER only says "still blocked". Once the task has left
  // 'blocked' (answered, cancelled, done, failed) it is false — drop it. The original
  // CREW BLOCKED stays must-deliver; only the reminder is moot.
  if (entry.kind === "task.blocked" && entry.payload?.reason === "renudge" && state !== undefined && state !== "blocked") {
    return { action: "skip", entry, reason: "moot-reminder" };
  }
  const nowTerminal = state !== undefined && TERMINAL_STATES.has(state) && state !== TERMINAL_EVENT_STATE[entry.kind];
  if (nowTerminal && isTransient(entry)) return { action: "skip", entry, reason: "task-terminal" };

  if (!entry.message) return { action: "deliver", entry };
  const stale = staleAge(Date.parse(entry.ts), opts.now);
  const annotation = nowTerminal ? `[task now ${state}] ` : "";
  if (!stale && !annotation) return { action: "deliver", entry };
  const annotated = annotation ? { ...entry, message: `${annotation}${entry.message}` } : entry;
  return { action: "deliver", entry: stale ? withStale(annotated, stale) : annotated };
}
