// Test slots, the reading side: settings and what runs or waits. The queue itself is shims/slot.mjs, plain JavaScript
// that runs without a build; both read the same settings and files, pinned by heavy-slots.test.ts in the CLI.
import fs from "node:fs";
import path from "node:path";
import type { SquadrantConfig } from "../config.js";
import { runtimeDir, stateRoot } from "./state-paths.js";

export const HEAVY_PRIORITIES = ["high", "normal", "low"] as const;
export type HeavyPriority = (typeof HEAVY_PRIORITIES)[number];

/** `defaults.heavy`. */
export interface HeavyConfig {
  /** "off": heavy commands start at once. */
  mode?: "on" | "off";
  /** Heavy commands at once on this machine (2). */
  slots?: number;
  /** Workers of a vitest that is called directly (4). */
  workers?: number;
  /** Which tools and scripts are heavy; replaces the list in shims/slot.mjs. */
  commands?: string[];
  /** Projects that are not "normal". */
  priority?: Record<string, HeavyPriority>;
}

export interface HeavySettings { mode: "on" | "off"; slots: number; workers: number; priority: Record<string, HeavyPriority> }

export const HEAVY_LIMITS = { slots: 8, workers: 16 } as const;
const OVERDUE_MS = 10 * 60_000;
const WAIT_STALE_MS = 15_000;

/** The folder with the shims, first on PATH in squadrant's sessions. */
export const shimsDir = (): string => path.join(runtimeDir(), "shims");
export const heavySlotsDir = (): string => path.join(stateRoot(), "heavy-slots");

const isPriority = (x: unknown): x is HeavyPriority => (HEAVY_PRIORITIES as readonly unknown[]).includes(x);
const isCount = (x: unknown, max: number): x is number => Number.isInteger(x) && (x as number) >= 1 && (x as number) <= max;

export function heavySettings(config: SquadrantConfig): HeavySettings {
  const h = config.defaults.heavy ?? {};
  const count = (v: unknown, fallback: number) => (isCount(v, Infinity) ? v : fallback);
  return {
    mode: h.mode === "off" ? "off" : "on",
    slots: count(h.slots, 2),
    workers: count(h.workers, 4),
    // The level of a project that was removed would keep a slot free for nobody.
    priority: Object.fromEntries(Object.entries(h.priority ?? {}).filter(([p, v]) => isPriority(v) && v !== "normal" && Object.hasOwn(config.projects, p))),
  };
}

/** A change of the settings, from the command or the dashboard. Throws a sentence for the person; changes `config` only when all of it is right. */
export function changeHeavy(config: SquadrantConfig, change: { mode?: unknown; slots?: unknown; workers?: unknown; priority?: unknown }): HeavySettings {
  const next: HeavyConfig = { ...config.defaults.heavy };
  if (change.mode !== undefined) {
    if (change.mode !== "on" && change.mode !== "off") throw new Error(`the test slots are "on" or "off", not "${String(change.mode)}"`);
    next.mode = change.mode;
  }
  for (const key of ["slots", "workers"] as const) {
    if (change[key] === undefined) continue;
    if (!isCount(change[key], HEAVY_LIMITS[key])) throw new Error(`${key} is a whole number from 1 to ${HEAVY_LIMITS[key]}, not "${String(change[key])}"`);
    next[key] = change[key];
  }
  if (change.priority !== undefined) {
    if (typeof change.priority !== "object" || change.priority === null) throw new Error("priority is a project with its level");
    const priority = { ...next.priority };
    for (const [project, level] of Object.entries(change.priority)) {
      if (!Object.hasOwn(config.projects, project)) throw new Error(`unknown project '${project}'. Known: ${Object.keys(config.projects).sort().join(", ") || "none"}`);
      if (!isPriority(level)) throw new Error(`the priority of ${project} is high, normal or low, not "${String(level)}"`);
      if (level === "normal") delete priority[project];
      else priority[project] = level;
    }
    next.priority = priority;
  }
  config.defaults.heavy = next;
  return heavySettings(config);
}

export interface HeavyEntry {
  project: string | null;
  /** Who started it, such as "captain t103". */
  session: string | null;
  command: string;
  cwd: string;
  /** When it started to run, or to wait. */
  since: number;
}

function alive(pid: unknown): boolean {
  if (typeof pid !== "number") return false;
  try { process.kill(pid, 0); return true; } catch (e) { /* harmless: this error is the answer "no such process" */ return (e as NodeJS.ErrnoException).code === "EPERM"; }
}

type Raw = HeavyEntry & { pid: number; child?: number; at?: number; seen?: number };

/** What runs and what waits now, the waiting ones in the order they go. Changes nothing. */
export function readHeavySlots(settings: HeavySettings, dir = heavySlotsDir(), now = Date.now()): { running: HeavyEntry[]; waiting: HeavyEntry[] } {
  const running: Raw[] = [], waiting: Raw[] = [];
  let names: string[] = [];
  try { names = fs.readdirSync(dir); } catch { /* harmless: no heavy command ran here yet */ }
  for (const name of names) {
    const list = /^slot-\d+\.json$/.test(name) ? running : /^wait-\d+\.json$/.test(name) ? waiting : undefined;
    if (!list) continue;
    try { list.push(JSON.parse(fs.readFileSync(path.join(dir, name), "utf-8")) as Raw); } catch { /* harmless: it ended since the listing */ }
  }
  const rank = (w: Raw) => (now - w.since >= OVERDUE_MS ? -1 : HEAVY_PRIORITIES.indexOf(settings.priority[w.project ?? ""] ?? "normal"));
  const plain = ({ project, session, command, cwd, since }: Raw, from = since): HeavyEntry => ({ project, session, command, cwd, since: from });
  return {
    running: running.filter((r) => alive(r.pid) || alive(r.child)).sort((a, b) => (a.at ?? 0) - (b.at ?? 0)).map((r) => plain(r, r.at)),
    waiting: waiting.filter((w) => alive(w.pid) && now - (w.seen ?? 0) < WAIT_STALE_MS).sort((a, b) => rank(a) - rank(b) || a.since - b.since || a.pid - b.pid).map((w) => plain(w)),
  };
}

/** "48s", "3m 12s" */
export function heavyDuration(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
}
