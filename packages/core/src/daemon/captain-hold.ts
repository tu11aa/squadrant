// #1179: the one captain delivery hold, shared by captain compact (#1015) and captain restart.
//
// While a project's captain is held, the delivery loop types and sends nothing for it: entries stay on
// the durable mailbox, the cursor does not move, and handed-but-unacked entries are not re-offered.
// The hold records WHY it is held. A compact hold lapses on its own (`until`); a restart hold never
// does — a captain that did not come back must not have messages typed into its bare shell.

export type CaptainHoldReason = "compact" | "restart";

interface Hold { reason: CaptainHoldReason; until?: number; onLapse?: () => void }

export interface CaptainHold {
  /** Hold (or re-arm) delivery for the project. `until` absent ⇒ the hold never lapses; `onLapse` runs once if it does.
   *  #1225: a compact hold never replaces a restart hold — returns false and leaves the restart's hold in place. */
  set(project: string, reason: CaptainHoldReason, until?: number, onLapse?: () => void): boolean;
  /** Lift the hold, only if it is held for `reason`. Returns whether it was lifted. */
  release(project: string, reason: CaptainHoldReason): boolean;
  /** Why the project is held, or undefined. A lapsed hold is dropped here. */
  reason(project: string): CaptainHoldReason | undefined;
  /** True while delivery must not type or send for the project. */
  held(project: string): boolean;
}

export function createCaptainHold(o: { now?: () => number } = {}): CaptainHold {
  const now = o.now ?? Date.now;
  const holds = new Map<string, Hold>();
  const reason = (project: string): CaptainHoldReason | undefined => {
    const h = holds.get(project);
    if (!h) return undefined;
    if (h.until === undefined || now() <= h.until) return h.reason;
    holds.delete(project);
    h.onLapse?.();
    return undefined;
  };
  return {
    set: (project, r, until, onLapse) => {
      if (r === "compact" && reason(project) === "restart") return false;
      holds.set(project, { reason: r, until, onLapse });
      return true;
    },
    release: (project, r) => (holds.get(project)?.reason === r ? holds.delete(project) : false),
    reason,
    held: (project) => reason(project) !== undefined,
  };
}
