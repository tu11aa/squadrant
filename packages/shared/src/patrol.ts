// Patrol: the one way a module of squadrant reports its own failure, and the switch. A new module reports here and
// never swallows an error silently. The collecting and the records are in @squadrant/patrol.
import { mkdirSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { loadConfig, type SquadrantConfig } from "./config.js";
import { writeFileAtomicSync } from "./lib/fs-atomic.js";
import { stateRoot } from "./lib/state-paths.js";

/** The modules of squadrant, as Patrol names them. */
export const FAULT_AREAS = [
  "daemon", "messages", "crews", "planner", "done-steps", "hooks", "commands", "patrol",
  "captains", "gate", "plugin-control", "agents", "cmux", "github", "telegram", "router",
  "knowledge", "documents", "dashboard", "config", "update",
] as const;
export type FaultArea = (typeof FAULT_AREAS)[number];

export interface FaultReport {
  area: FaultArea;
  /** What happened, in words. */
  what: string;
  error?: unknown;
  project?: string;
  task?: string;
  /** A lost message, a lost report or a failed step: a fault at the first time. A crash always is. */
  first?: boolean;
  /** Told by a person or an agent, in their own words. */
  said?: boolean;
}

/** One file of the inbox. */
export interface FaultEntry {
  at: number;
  area: FaultArea;
  what: string;
  error?: { name: string; code?: string; message: string; stack?: string };
  project?: string;
  task?: string;
  first?: boolean;
  said?: boolean;
  /** A line of a log of the whole machine: it may name any project. */
  raw?: boolean;
  /** No fault, however often: the same refusal on many cards, which points at our instructions or the gate. */
  look?: boolean;
  /** It stands on a card that already waits for the operator: listed, but no healer starts for it by itself. */
  asked?: boolean;
}

export const patrolRoot = (root: string = stateRoot()): string => join(root, "patrol");
export const patrolInbox = (root: string = stateRoot()): string => join(patrolRoot(root), "inbox");

export const patrolOn = (config: SquadrantConfig): boolean => config.defaults.patrol !== "off";

export const isFaultArea = (x: unknown): x is FaultArea => (FAULT_AREAS as readonly unknown[]).includes(x);

/** `seen`: not often enough to count yet. `look`: no fault, but worth a look. `repaired` (by script) and `ignored` are closed. */
export type FaultState = "seen" | "fault" | "look" | "repaired" | "ignored";

/** What a healer says about the cause of a fault. */
export const FAULT_CAUSES = ["found", "not-found", "not-ours", "no-fault", "fixed-already"] as const;
export type FaultCause = (typeof FAULT_CAUSES)[number];
export const isFaultCause = (x: unknown): x is FaultCause => (FAULT_CAUSES as readonly unknown[]).includes(x);

/** One distinct problem of squadrant, however often it happened. */
export interface Fault {
  id: string;
  area: FaultArea;
  title: string;
  /** The error's code or name, or "report". */
  kind: string;
  /** Where in the code, when a stack said so. */
  place?: string;
  state: FaultState;
  count: number;
  firstAt: number;
  lastAt: number;
  /** The newest occurrences, for "the third time within 24 hours". */
  times: number[];
  /** Projects it was seen in. */
  projects: string[];
  task?: string;
  raw?: true;
  asked?: true;
  ignored?: { why: string; at: number; by: string; count: number };
  repaired?: { at: number; how: string };
  history: { at: number; text: string }[];
}

/** What was kept of one occurrence. */
export interface FaultEvidence {
  at: number;
  what: string;
  error?: FaultEntry["error"];
  project?: string;
  task?: string;
  /** Lines around it, the version, the card or crew: whatever the source had. */
  lines?: string[];
  version?: string;
}

/** Minutes between two looks for hanging work. The planner's old setting is still read. */
export function patrolEveryMinutes(config: SquadrantConfig): number {
  const n = config.defaults.patrolEveryMinutes ?? config.defaults.planner?.patrol?.everyMinutes;
  return typeof n === "number" && n > 0 ? n : 30;
}

const between = (n: unknown, min: number, max: number, or: number): number => (typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : or);
export const HEALERS_MAX = 3;
export const HEALS_PER_DAY_MAX = 20;
/** Healers at work at once. One that waits for the operator is not at work. */
export const patrolHealers = (config: SquadrantConfig): number => between(config.defaults.patrolHealers, 1, HEALERS_MAX, 1);
/** Healers started on one day, whatever came of them; 0: none. */
export const patrolHealsPerDay = (config: SquadrantConfig): number => between(config.defaults.patrolHealsPerDay, 0, HEALS_PER_DAY_MAX, 5);

const SYSTEM_ERRORS = [TypeError, ReferenceError, RangeError, SyntaxError, EvalError, URIError];

/** The machine is offline, or the other side is. */
const NETWORK_AWAY = new Set(["ENOTFOUND", "EAI_AGAIN", "ENETDOWN", "ENETUNREACH", "EHOSTUNREACH", "ETIMEDOUT", "ECONNRESET"]);
const isNetworkAway = (e: Error): boolean => NETWORK_AWAY.has((e as NodeJS.ErrnoException).code ?? "") || (e instanceof TypeError && e.message === "fetch failed");

/** A programming or system error. A plain sentence is an answer to a person, not a fault, and neither is the network being away. */
export const isCrash = (e: unknown): boolean =>
  e instanceof Error && !isNetworkAway(e) && (SYSTEM_ERRORS.some((c) => e instanceof c) || typeof (e as NodeJS.ErrnoException).syscall === "string");

/** A loop must not fill the disk: per process and minute, and for the inbox as a whole. */
const SAME_PER_MINUTE = 5;
const INBOX_MAX = 500;
const told = new Map<string, { from: number; n: number }>();
let seq = 0;

/** @internal tests only */
export const _resetReportCapForTest = (): void => told.clear();

const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n)}…` : s);

function errorOf(e: unknown): FaultEntry["error"] {
  if (e === undefined || e === null) return undefined;
  if (!(e instanceof Error)) return { name: "Error", message: cut(String(e), 500) };
  const code = (e as NodeJS.ErrnoException).code;
  return { name: e.name, ...(typeof code === "string" ? { code } : {}), message: cut(e.message, 500), ...(e.stack ? { stack: cut(e.stack, 4000) } : {}) };
}

/**
 * Put one failure where Patrol finds it. Never throws, needs no daemon, and does nothing while Patrol is off.
 * Gives whether it was saved.
 */
export function reportFault(r: FaultReport, o: { stateRoot?: string; config?: () => SquadrantConfig } = {}): boolean {
  try {
    let on = true;
    try { on = patrolOn((o.config ?? loadConfig)()); } catch { /* a config that cannot be read is itself a reason to collect */ }
    if (!on) return false;
    const now = Date.now();
    const error = errorOf(r.error);
    const key = `${r.area}|${r.what}|${error?.message ?? ""}`;
    const seen = told.get(key);
    if (!seen || now - seen.from > 60_000) told.set(key, { from: now, n: 1 });
    else if (++seen.n > SAME_PER_MINUTE) return false;
    const dir = patrolInbox(o.stateRoot);
    mkdirSync(dir, { recursive: true });
    if (readdirSync(dir).length >= INBOX_MAX) return false;
    const entry: FaultEntry = {
      at: now, area: r.area, what: cut(r.what, 500), ...(error ? { error } : {}),
      ...(r.project ? { project: r.project } : {}), ...(r.task ? { task: r.task } : {}), ...(r.first ? { first: true } : {}), ...(r.said ? { said: true } : {}),
    };
    writeFileAtomicSync(join(dir, `${now}-${process.pid}-${String(seq++).padStart(5, "0")}.json`), JSON.stringify(entry), 0o600);
    return true;
  } catch { return false; /* telling of a fault must never add one */ }
}
