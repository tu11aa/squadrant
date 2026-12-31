// What went wrong when a step or the local gate did not pass: did it do its job and say no to the work, or did it break
// by itself? Only where it happens can that be known, so it goes with the event; Patrol lists the second (t81).
import type { PlannerEvent } from "@squadrant/shared";

/** A step or the gate said no to the work. Any other error means that it broke by itself. */
export class Refused extends Error {
  /** `said`: what it said no to, one entry per thing, without details. `broke`: what gave no answer besides. */
  constructor(message: string, readonly said: string[], readonly broke?: string) { super(message); }
}

/** The thing itself, up to its first full stop or colon: "No live check", "It conflicts with develop". */
export const headline = (text: string): string => /^(.*?)(?: in)?(?:[.:](?:\s|$)|$)/s.exec(text)![1];

export type Happened = Pick<PlannerEvent, "step" | "broke" | "said" | "decision">;
/** For the event of a failure. Two steps can say the same words, so a step's name goes with them. */
export function whatHappened(e: Error, step?: string): Happened {
  const is = step ? { step } : {};
  if (!(e instanceof Refused)) return { ...is, broke: e.message };
  return { ...is, ...(e.broke ? { broke: e.broke } : {}), ...(e.said.length ? { said: e.said.map((s) => (step ? `${step}: ${s}` : s)) } : {}) };
}
