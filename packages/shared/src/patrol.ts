// Patrol: the one way a module of squadrant reports its own failure, and the switch. A new module reports here and
// never swallows an error silently. The collecting and the records are in @squadrant/patrol.
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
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
  /**
   * When it counts. `true`: at the first time, for what is lost, a damaged file of ours, and all that can be told only
   * once per process, day or outage. Left out: a crash at once, all else at the third time within 24 hours. `false`: at
   * the third time whatever the error is called, as for an answer of another program that cannot be parsed.
   */
  first?: boolean;
  /** The call that failed leaves this Mac. Patrol drops it when the network, a rate limit or the other side was the reason. */
  outside?: boolean;
  /** For what every command, hook and run meets again: told once an hour for this key, over all processes. */
  once?: string;
  /** Told by a person or an agent, in their own words. */
  said?: boolean;
}

/** Worth a look, and no fault: the same refusal on many cards, a log line that comes unusually often, or a request that got no answer. */
export type FaultLook = "cards" | "line" | "no-answer";

/** One file of the inbox. */
export interface FaultEntry {
  at: number;
  area: FaultArea;
  what: string;
  error?: { name: string; code?: string; message: string; stack?: string; cause?: string };
  project?: string;
  task?: string;
  first?: boolean;
  outside?: boolean;
  said?: boolean;
  /** A line of a log of the whole machine: it may name any project. */
  raw?: boolean;
  /** No fault, however often. */
  look?: FaultLook;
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
  /** What is worth a look about it. A record of before has none and is about cards. */
  look?: FaultLook;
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
/** Off: no new healer starts; the limit of a day is kept for when it is on again. */
export const patrolAutoFix = (config: SquadrantConfig): boolean => config.defaults.patrolAutoFix !== "off";

/** On a develop build Patrol installs the newest develop by itself. A release never does. */
export const patrolUpdates = (config: SquadrantConfig): boolean => config.defaults.patrolUpdates !== "off";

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

/** JSON.parse quotes what it could not read: that is content of a file or a message, and stays out. */
const unquoted = (s: string) => s.replace(/, (?:\.\.\.)?"[\s\S]*?"(?:\.\.\.)? is not valid JSON/, ": it is not valid JSON");

/** The arguments of a command may hold a message: only its first words stay. */
function shortCommand(e: Error, s: string): string {
  const { cmd, stderr } = e as Error & { cmd?: string; stderr?: unknown };
  const said = /^Command failed: ([\s\S]*)$/.exec(e.message)?.[1];
  if (said === undefined) return s;
  const after = stderr ? String(stderr).trimEnd() : "";
  const all = cmd ?? (after && said.trimEnd().endsWith(after) ? said.trimEnd().slice(0, -after.length).trimEnd() : said.split("\n")[0]);
  return s.replace(all, all.split(/\s+/).slice(0, 3).join(" "));
}

function errorOf(e: unknown): FaultEntry["error"] {
  if (e === undefined || e === null) return undefined;
  if (!(e instanceof Error)) return { name: "Error", message: cut(String(e), 500) };
  const code = (e as NodeJS.ErrnoException).code;
  const cause = e.cause as NodeJS.ErrnoException | undefined;
  const why = cause && typeof cause === "object" ? unquoted([cause.code, cause.message].filter(Boolean).join(" ")) : "";
  return { name: e.name, ...(typeof code === "string" ? { code } : {}), message: cut(shortCommand(e, unquoted(e.message)), 500), ...(e.stack ? { stack: cut(shortCommand(e, unquoted(e.stack)), 4000) } : {}), ...(why ? { cause: cut(why, 200) } : {}) };
}

/** Errors that were reported here. Whoever gets one of them later need not tell of it again. */
const reported = new WeakSet<object>();
export const wasReported = (error: unknown): boolean => typeof error === "object" && error !== null && reported.has(error);

const HOUR_MS = 3_600_000;
function toldLately(key: string, root?: string): boolean {
  const dir = join(patrolRoot(root), "told");
  const file = join(dir, createHash("sha1").update(key).digest("hex").slice(0, 16));
  try {
    if (Date.now() - statSync(file).mtimeMs < HOUR_MS) return true;
  } catch { /* harmless: it was never told */ }
  mkdirSync(dir, { recursive: true });
  writeFileSync(file, "");
  return false;
}

/**
 * Put one failure where Patrol finds it. Never throws, needs no daemon, and does nothing while Patrol is off.
 * Gives whether it was saved.
 */
export function reportFault(r: FaultReport, o: { stateRoot?: string; config?: () => SquadrantConfig } = {}): boolean {
  if (typeof r.error === "object" && r.error !== null) reported.add(r.error);
  try {
    let on = true;
    try { on = patrolOn((o.config ?? loadConfig)()); } catch { /* harmless: a config that cannot be read is itself a reason to collect */ }
    if (!on) return false;
    if (r.once && toldLately(`${r.area}|${r.once}`, o.stateRoot)) return false;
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
      ...(r.project ? { project: r.project } : {}), ...(r.task ? { task: r.task } : {}), ...(r.first !== undefined ? { first: r.first } : {}), ...(r.outside ? { outside: true } : {}), ...(r.said ? { said: true } : {}),
    };
    writeFileAtomicSync(join(dir, `${now}-${process.pid}-${String(seq++).padStart(5, "0")}.json`), JSON.stringify(entry), 0o600);
    return true;
  } catch { return false; /* harmless: telling of a fault must never add one */ }
}

/**
 * A file of squadrant that is there and cannot be read or parsed. A missing one is no failure. `torn`: another process
 * may be writing it at that moment, so it counts at the third time.
 */
export function reportDamaged(area: FaultArea, file: string, error: unknown, o: { project?: string; torn?: boolean; stateRoot?: string; config?: () => SquadrantConfig } = {}): void {
  const code = (error as NodeJS.ErrnoException | undefined)?.code;
  if (code === "ENOENT" || code === "ENOTDIR") return;
  reportFault({ area, what: `a file cannot be read or parsed: ${file.replace(homedir(), "~")}`, error, ...(o.project ? { project: o.project } : {}), first: !o.torn, once: file }, o);
}
