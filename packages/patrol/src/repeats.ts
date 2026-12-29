// A line of the daemon log that says nothing of a failure and still comes unusually often. A repair that squadrant does
// again and again repairs nothing: a fault. Any other line is worth a look, and no more.
import type { FaultArea } from "@squadrant/shared";
import { normalise } from "./fingerprint.js";

const DAY_MS = 86_400_000;
/** Within 24 hours. On a real log of 70 days the most frequent ordinary line comes 129 times a day. */
const REPAIRS = 20;
const LINES = 500;
/** Kinds of line that are remembered. */
const KEPT = 1000;
const REPAIR = /\brestart-trigger\b|\b(?:repaired|rewrote|re-?registered|re-?installed)\b/i;

/** By the shape of a line: how often it came since `from`, and that it is in the list for this day. */
export type Repeats = Record<string, { from: number; n: number; told?: true }>;
export interface Often { at: number; what: string; line: string; area: FaultArea; repair: boolean }

/** What to remember for the next run, and what goes into the list now: each shape once in its 24 hours. */
export function countRepeats(was: Repeats, lines: { at: number; text: string; line: string; area: FaultArea }[]): { kept: Repeats; often: Often[] } {
  const all = new Map(Object.entries(was));
  const often: Often[] = [];
  for (const l of lines) {
    const shape = normalise(l.text).slice(0, 200);
    const before = all.get(shape);
    const now = before && l.at - before.from < DAY_MS ? { ...before, n: before.n + 1 } : { from: l.at, n: 1 };
    const repair = REPAIR.test(l.text);
    const max = repair ? REPAIRS : LINES;
    if (now.n >= max && !now.told) {
      now.told = true;
      often.push({ at: l.at, what: `${repair ? "the same repair" : "the same log line"} ${max} times within 24 hours: ${shape}`, line: l.line, area: l.area, repair });
    }
    // The newest are at the end.
    all.delete(shape);
    all.set(shape, now);
  }
  return { kept: Object.fromEntries([...all].slice(-KEPT)), often };
}
