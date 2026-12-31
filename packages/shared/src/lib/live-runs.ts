// t133: every run of a live check stays. The folder of a card's live check holds one folder per run, named by its time;
// a folder that was checked before there were runs is itself the first one. plugin/skills/live-check/checks.mjs makes
// the same names without this file.
import { mkdirSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

export const RUN_NAME = /^run-(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)(\d\d)(?:-(\d+))?$/;

export interface LiveRun {
  dir: string;
  at: number;
  /** The commit that was checked. */
  build?: string;
  /** Checks by their status; empty when the run wrote no review.json. */
  counts: Record<string, number>;
}

/** The folder that holds the runs, also when one run of it is named. */
export const liveFolder = (path: string): string => (RUN_NAME.test(basename(path)) ? dirname(path) : path);

/** Makes the folder of a new run. An earlier one is never given again. */
export function newRun(folder: string, now = new Date()): string {
  const base = liveFolder(folder);
  mkdirSync(base, { recursive: true });
  const name = `run-${now.toLocaleString("sv-SE").replace(/[-:]/g, "").replace(" ", "-")}`;
  for (let n = 1; ; n++) {
    const dir = join(base, n > 1 ? `${name}-${n}` : name);
    try { mkdirSync(dir); return dir; }
    catch (e) { if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e; }
  }
}

const mtime = (file: string): number | undefined => statSync(file, { throwIfNoEntry: false })?.mtimeMs;
const written = (dir: string) => mtime(join(dir, "review.json")) ?? mtime(join(dir, "review.html"));

function read(dir: string, at: number): LiveRun {
  const counts: Record<string, number> = {};
  try {
    const r = JSON.parse(readFileSync(join(dir, "review.json"), "utf-8"));
    for (const c of r.checks) counts[c.status] = (counts[c.status] ?? 0) + 1;
    return { dir, at, ...(typeof r.build === "string" ? { build: r.build } : {}), counts };
  } catch { /* harmless: listed as a run without a result */ return { dir, at, counts: {} }; }
}

/** Newest first. Empty for a folder without run folders, and for what is no folder. */
export function liveRuns(folder: string): LiveRun[] {
  let names: string[];
  try { names = readdirSync(folder, { withFileTypes: true }).filter((e) => e.isDirectory() && RUN_NAME.test(e.name)).map((e) => e.name); }
  catch { /* harmless: no folder has no runs */ return []; }
  if (!names.length) return [];
  const runs = names.map((name) => {
    const [, y, mo, d, h, mi, s, n] = RUN_NAME.exec(name)!;
    return { run: read(join(folder, name), new Date(+y, +mo - 1, +d, +h, +mi, +s).getTime()), n: Number(n ?? 1) };
  });
  const own = written(folder);
  if (own !== undefined) runs.push({ run: read(folder, own), n: 0 });
  return runs.sort((a, b) => b.run.at - a.run.at || b.n - a.n).map((r) => r.run);
}

/** The folder whose page is opened: the newest run that wrote something. A run folder, or one without runs, is itself. */
export const runDir = (path: string): string => (RUN_NAME.test(basename(path)) ? path : liveRuns(path).find((r) => written(r.dir) !== undefined)?.dir ?? path);
