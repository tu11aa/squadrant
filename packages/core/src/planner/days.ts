// #1298: local calendar days and goal periods. Pure; "now" is always passed in.
import type { Day, PlannerHorizon } from "@squadrant/shared";

const pad = (n: number) => String(n).padStart(2, "0");

export function dayOf(at: number): Day {
  const d = new Date(at);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/** Noon, so a daylight-saving change never moves the day. */
const noon = (day: Day) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d, 12); };

export const addDays = (day: Day, n: number): Day => { const d = noon(day); d.setDate(d.getDate() + n); return dayOf(d.getTime()); };

export const daysBetween = (from: Day, to: Day): number => Math.round((noon(to).getTime() - noon(from).getTime()) / 86_400_000);

export function parseDay(v: string): Day {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || dayOf(noon(v).getTime()) !== v) throw new Error(`'${v}' is not a day (use YYYY-MM-DD)`);
  return v;
}

/** The last day of the period `today` is in. A week ends on Friday; from Saturday on, on Sunday. */
export function periodEnd(horizon: PlannerHorizon, today: Day): Day {
  if (horizon === "day") return today;
  const d = noon(today);
  if (horizon === "month") return dayOf(new Date(d.getFullYear(), d.getMonth() + 1, 0, 12).getTime());
  const weekday = d.getDay() || 7; // Monday 1 … Sunday 7
  return addDays(today, (weekday <= 5 ? 5 : 7) - weekday);
}

/** "today", "tomorrow", "Fri 25 Dec". */
export function sayDay(day: Day, today: Day): string {
  const n = daysBetween(today, day);
  if (n === 0) return "today";
  if (n === 1) return "tomorrow";
  if (n === -1) return "yesterday";
  return noon(day).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" }).replace(",", "");
}

export function sayDaysLeft(n: number): string {
  if (n === 0) return "ends today";
  return n < 0 ? `${-n} day${n === -1 ? "" : "s"} over` : `${n} day${n === 1 ? "" : "s"} left`;
}
