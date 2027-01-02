// Which fault gets the next healer, and why none starts now.
import type { Fault, FaultArea } from "@squadrant/shared";
import type { Heal } from "./heals.js";

const REPAIR = "repaired by script: ";

/** A repair by script does not remove the cause: a restarted daemon, or a second repair of the same kind, needs one all the same. */
const repairedAgain = (f: Fault): boolean => f.area === "daemon" || f.history.filter((x) => x.text.startsWith(REPAIR)).length > 1;

/** May a healer start for it? What a person asked for may be anything that is not ignored. */
export function wantsHealer(f: Fault, h?: Heal): boolean {
  if (f.state === "ignored") return false;
  if (h?.task || h?.end) return false;
  if (h?.asked) return true;
  return !f.asked && (f.state === "fault" || (f.state === "repaired" && repairedAgain(f)));
}

/** squadrant down, lost work, lost messages, everything else. */
const ORDER: Partial<Record<FaultArea, number>> = { daemon: 0, crews: 1, captains: 1, planner: 1, "done-steps": 1, messages: 2, hooks: 2 };
const rank = (f: Fault) => ORDER[f.area] ?? 3;

const dayOf = (at: number) => new Date(at).toDateString();
/** Healers that were started on the day of `now`, whatever came of them. */
export const startedOn = (heals: Heal[], now: number): number => heals.flatMap((h) => h.starts).filter((at) => dayOf(at) === dayOf(now)).length;

export interface QueueFacts {
  faults: Fault[];
  heals: Heal[];
  now: number;
  /** Healers at work; one whose card waits for the operator is not. */
  atWork: number;
  healers: number;
  perDay: number;
  /** False: the operator switched it off. */
  autoFix?: boolean;
  /** Why this machine starts nothing now. */
  held?: string;
}

export const AUTO_FIX_OFF = "auto fix is off";

/** `why`: set when something waits and none starts. */
export function nextHeal(q: QueueFacts): { next?: Fault; waiting: Fault[]; why?: string } {
  const of = new Map(q.heals.map((h) => [h.fault, h]));
  // A healer that hangs is the business of the rules for hanging cards, never of another healer.
  const ownCard = (f: Fault) => !!f.task && q.heals.some((h) => h.task === f.task && f.projects.includes(h.project));
  const asked = (f: Fault) => of.get(f.id)?.asked?.at;
  const waiting = q.faults.filter((f) => wantsHealer(f, of.get(f.id)) && (asked(f) || !ownCard(f))).sort((a, b) =>
    (asked(a) ?? Infinity) - (asked(b) ?? Infinity) || rank(a) - rank(b) || a.firstAt - b.firstAt);
  if (!waiting.length) return { waiting };
  const today = startedOn(q.heals, q.now);
  const why = q.autoFix === false ? AUTO_FIX_OFF
    : q.perDay === 0 ? "healing is off (0 a day)"
    : today >= q.perDay ? `${today} healer${today === 1 ? " was" : "s were"} started today, the rest wait until tomorrow`
    : q.atWork >= q.healers ? (q.atWork === 1 ? "another healer is at work" : `${q.atWork} healers are at work`)
    : q.held;
  return why ? { waiting, why } : { waiting, next: waiting[0] };
}
