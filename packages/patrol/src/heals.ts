// The record of one healing: one file per fault, beside the fault's own. Only the daemon writes it, so the run and the
// daemon never write the same file; the tab and the CLI read it, also with the daemon down.
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { patrolRoot, writeFileAtomicSync, type Fault, type FaultState } from "@squadrant/shared";

export const CAUSES = ["found", "not-found", "not-ours", "no-fault", "fixed-already"] as const;
export type CauseKind = (typeof CAUSES)[number];
export const isCauseKind = (x: unknown): x is CauseKind => (CAUSES as readonly unknown[]).includes(x);

/** What a healing is at; everything before it is through. `here`: the build with the fix runs on this machine. */
export const HEAL_STEPS = ["cause", "ticket", "plan", "fix", "merged", "here"] as const;
export type HealStep = (typeof HEAL_STEPS)[number];

/** Why the operator is needed. */
export type HealWait = "danger" | "no-cause" | "not-ours" | "question" | "failed" | "back" | "other";

export interface Heal {
  fault: string;
  /** The project whose board has the card. */
  project: string;
  /** A person asked for this one next. */
  asked?: { at: number; by: string };
  task?: string;
  /** When a healer was started for it. */
  starts: number[];
  /** Tries at this fault; the second is the last one. */
  attempts: number;
  step: HealStep;
  waits?: { at: number; kind: HealWait; text: string };
  cause?: { at: number; is: CauseKind; title: string; text: string; commit?: string };
  /** `made`: Patrol created it, so Patrol may close it. */
  ticket?: { url: string; made?: true };
  /** The verdict of its plan. */
  verdict?: { safe?: string; danger?: string };
  /** What was built, in the healer's words, and where. */
  merged?: { at: number; sha?: string; pr?: string; fix?: string };
  /** Since when the running build has the fix. */
  here?: number;
  healed?: number;
  /** It ended without a fix of its own. */
  end?: { at: number; is: "no-fault" | "same" | "fixed-already" | "dropped"; text: string };
  /** Notices that were given, so that none is given twice. */
  told?: string[];
  history: { at: number; text: string }[];
}

const ID = /^f-[0-9a-f]{10}$/;
const HISTORY_KEPT = 50;

export function createHeals(stateRoot: string) {
  const dir = join(patrolRoot(stateRoot), "heals");
  const read = (name: string): Heal | undefined => {
    try { return JSON.parse(readFileSync(join(dir, name), "utf-8")) as Heal; } catch { return undefined; /* harmless: no record yet, or one that is damaged and is written anew */ }
  };
  return {
    get: (id: string): Heal | undefined => (ID.test(id) ? read(`${id}.json`) : undefined),
    all(): Heal[] {
      let names: string[];
      try { names = readdirSync(dir).filter((n) => n.endsWith(".json")); } catch { return []; /* harmless: nothing was healed yet */ }
      return names.flatMap((n) => read(n) ?? []);
    },
    put(h: Heal): Heal {
      h.history = h.history.slice(-HISTORY_KEPT);
      mkdirSync(dir, { recursive: true });
      writeFileAtomicSync(join(dir, `${h.fault}.json`), JSON.stringify(h), 0o600);
      return h;
    },
  };
}
export type Heals = ReturnType<typeof createHeals>;

/** Is a healer's card open for it? */
export const isHealing = (h: Heal | undefined): boolean => !!h?.task && !h.end && !h.merged;

/** Where a fault stands for a reader: its own state, until a healer has it. */
export type Stand = FaultState | "fixing" | "waits" | "merged" | "healed" | "no-fault" | "elsewhere" | "left";
export function standOf(f: Fault, h: Heal | undefined): Stand {
  if (f.state === "ignored" || !h || (!h.task && !h.end)) return f.state;
  if (h.waits) return "waits";
  if (h.end) return h.end.is === "no-fault" ? "no-fault" : h.end.is === "dropped" ? "left" : "elsewhere";
  return h.healed ? "healed" : h.merged ? "merged" : "fixing";
}
/** Nothing is open about it any more. */
export const isSettled = (s: Stand): boolean => ["repaired", "ignored", "healed", "no-fault", "elsewhere", "left"].includes(s);
