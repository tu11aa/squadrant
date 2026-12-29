// A gate or a step that says no to the work is no fault: its session solves it, and it stays in the card's history.
// Only when many cards hear the same is it worth a look: then our instructions or the gate may be wrong (t81).
import { normalise } from "./fingerprint.js";

/** This many different cards within this time. */
const MANY_CARDS = 3;
const WITHIN_MS = 7 * 86_400_000;
const KEPT = 500;

export interface Refusal {
  at: number;
  /** What said no, without details: "No live check", "Lint: 2 rules broken". */
  said: string;
  project: string;
  task: string;
  /** The whole sentence of the card's history. */
  text: string;
  /** It is in the list already. */
  told?: true;
}

const what = (r: Refusal) => normalise(r.said);
const card = (r: Refusal) => `${r.project}/${r.task}`;

/** What to remember for the next run, and what goes into the list now: from the third card on, each card once. */
export function countRefusals(was: Refusal[], fresh: Refusal[], now: number): { kept: Refusal[]; many: Refusal[] } {
  const byCard = new Map<string, Refusal>();
  for (const r of [...was, ...fresh]) {
    if (r.at <= now - WITHIN_MS) continue;
    const key = `${what(r)}|${card(r)}`;
    const before = byCard.get(key);
    // Its newest one counts, and it is listed once as long as it goes on.
    byCard.set(key, { ...(before && before.at > r.at ? before : r), ...(before?.told || r.told ? { told: true as const } : {}) });
  }
  const kept = [...byCard.values()].sort((a, b) => a.at - b.at).slice(-KEPT);
  const cards = new Map<string, number>();
  for (const r of kept) cards.set(what(r), (cards.get(what(r)) ?? 0) + 1);
  const many = kept.filter((r) => !r.told && cards.get(what(r))! >= MANY_CARDS);
  for (const r of many) r.told = true;
  return { kept, many };
}
