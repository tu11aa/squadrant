// What the tab, the CLI and MCP list: open faults always, closed ones of a range of days, or a search.
import type { Fault, FaultState } from "@squadrant/shared";
import { isSettled, type Heal, type Stand } from "./heals.js";

export const RANGE_DAYS = 30;
export const SEARCH_HITS = 50;

export interface ListQuery {
  /** Days, YYYY-MM-DD, local. Today when left out. */
  from?: string;
  to?: string;
  /** All days, the newest ${SEARCH_HITS}. */
  search?: string;
  /** "open", "closed" or one state. */
  state?: Stand | "open" | "closed";
}
/** One without its healing stands where its own state says. */
type Row = Fault & { stand?: Stand; heal?: Heal };

export const isOpen = (f: { state: FaultState; stand?: Stand }): boolean => !isSettled(f.stand ?? f.state);
/** When it was over, or last seen. */
const lastOf = (f: Row) => Math.max(f.lastAt, f.heal?.healed ?? 0, f.heal?.end?.at ?? 0);

const DAY = /^(\d{4})-(\d\d)-(\d\d)$/;
function dayStart(day: string): Date {
  const m = DAY.exec(day);
  if (!m) throw new Error(`a day is YYYY-MM-DD, not '${day}'`);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}
const plus = (d: Date, days: number) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);

/** [from, until) in ms. A range longer than 30 days moves its other end. */
export function range(q: ListQuery, now: number): [number, number] {
  const n = new Date(now);
  const today = new Date(n.getFullYear(), n.getMonth(), n.getDate());
  let to = q.to ? dayStart(q.to) : today;
  let from = q.from ? dayStart(q.from) : to;
  if (from > to) [from, to] = [to, from];
  if (plus(from, RANGE_DAYS - 1) < to) {
    if (q.to && !q.from) from = plus(to, 1 - RANGE_DAYS);
    else to = plus(from, RANGE_DAYS - 1);
  }
  return [from.getTime(), plus(to, 1).getTime()];
}

const inState = (f: Row, s: ListQuery["state"]) => !s || (s === "open" ? isOpen(f) : s === "closed" ? !isOpen(f) : (f.stand ?? f.state) === s);

/** Newest first. */
export function listRange<T extends Row>(all: T[], q: ListQuery, now: number): T[] {
  const sorted = all.filter((f) => inState(f, q.state)).sort((a, b) => b.lastAt - a.lastAt);
  const needle = q.search?.trim().toLowerCase();
  if (needle) {
    return sorted.filter((f) => `${f.id} ${f.area} ${f.title} ${f.kind} ${f.place ?? ""} ${f.task ?? ""} ${f.projects.join(" ")} ${f.heal?.task ?? ""} ${f.heal?.ticket?.url ?? ""} ${f.heal?.cause?.title ?? ""}`.toLowerCase().includes(needle)).slice(0, SEARCH_HITS);
  }
  const [from, until] = range(q, now);
  return sorted.filter((f) => isOpen(f) || (lastOf(f) >= from && lastOf(f) < until));
}
