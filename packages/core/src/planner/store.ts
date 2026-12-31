// #1298: where planner records live. The daemon is the only writer, so tasks are cached after the first read.
//
//   <stateRoot>/_planner/<project>/tasks/<id>.json   task records (system state)
//   <stateRoot>/_planner/<project>/events.jsonl      append-only log
//   <stateRoot>/_planner/<project>/meta.json         counter, dismissed sessions, last daily runs
//   <stateRoot>/_planner/_runs/<scope>.json          the last run of automatic mode
//   <stateRoot>/_planner/_runs/<scope>/<started>.json  the reports of its runs, 30 days long (t63)
//   <plannerRoot>/goals/<scope>.json                 goals (the operator's documents)
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { reportDamaged, writeFileAtomicSync, type Day, type PlannerEvent, type PlannerGoal, type PlannerModeView, type PlannerPatrolCause, type PlannerPatrolView, type PlannerRunReport, type PlannerRunView, type PlannerTask } from "@squadrant/shared";

export interface PlannerMeta {
  nextTask: number;
  /** Sessions the operator said to ignore. */
  dismissed: string[];
  lastMorning?: Day;
  /** When that message was written: the next one tells what came after it. */
  lastMorningAt?: number;
  lastEvening?: Day;
  /** Every day before this one has its final daily log. */
  closedUpTo?: Day;
  /** The goal scope the project was in when it was last looked at. */
  scope?: string;
  /** t35: absent on manual. */
  mode?: PlannerModeView;
  patrol?: PlannerPatrolRecord;
}

/** t35: the patrol of one project, over a daemon restart. */
export interface PlannerPatrolRecord {
  at?: number;
  last?: PlannerPatrolView["last"];
  /** The last message to the commander. `seq`: its place in the mailbox, until it was seen whether it was taken. */
  sent?: { seq?: number; cards: { task: string; cause: PlannerPatrolCause }[] };
}

/** A run as it is kept: what the board shows, and which mornings it was told on. */
export interface PlannerRunRecord extends PlannerRunView { toldAt?: number }

export interface EventQuery { since?: number; until?: number; task?: string; goal?: string; limit?: number }

/** Project, task and scope names reach the disk: one plain path segment each. */
function segment(kind: string, s: unknown): string {
  if (typeof s !== "string" || !s || s === "." || s === ".." || /[/\\\0]/.test(s)) throw new Error(`invalid ${kind} '${String(s)}'`);
  return s;
}

const readJson = <T>(file: string): T | undefined => {
  try { return JSON.parse(readFileSync(file, "utf-8")) as T; } catch (e) { reportDamaged("planner", file, e); return undefined; }
};
const writeJson = (file: string, v: unknown) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileAtomicSync(file, JSON.stringify(v, null, 2) + "\n");
};

export function createPlannerStore(roots: { stateRoot: string; docsRoot: string }) {
  const dir = (project: string) => join(roots.stateRoot, "_planner", segment("project", project));
  const taskFile = (project: string, id: string) => join(dir(project), "tasks", `${segment("task", id)}.json`);
  const metaFile = (project: string) => join(dir(project), "meta.json");
  const eventsFile = (project: string) => join(dir(project), "events.jsonl");
  const goalsFile = (scope: string) => join(roots.docsRoot, "goals", `${segment("scope", scope).replace(":", "-")}.json`);

  const runFile = (scope: string) => join(roots.stateRoot, "_planner", "_runs", `${segment("scope", scope).replace(":", "-")}.json`);
  const reportsDir = (scope: string) => runFile(scope).replace(/\.json$/, "");
  const reportFile = (scope: string, startedAt: number) => join(reportsDir(scope), `${startedAt}.json`);

  const cache = new Map<string, Map<string, PlannerTask>>();
  const lastSeq = new Map<string, number>();

  function load(project: string): Map<string, PlannerTask> {
    let m = cache.get(project);
    if (m) return m;
    m = new Map();
    const d = join(dir(project), "tasks");
    if (existsSync(d)) {
      for (const f of readdirSync(d)) {
        const t = f.endsWith(".json") ? readJson<PlannerTask>(join(d, f)) : undefined;
        if (t?.id) m.set(t.id, t);
      }
    }
    cache.set(project, m);
    return m;
  }

  function readEvents(project: string): PlannerEvent[] {
    let raw: string;
    try { raw = readFileSync(eventsFile(project), "utf-8"); } catch (e) { reportDamaged("planner", eventsFile(project), e, { project }); return []; }
    const out: PlannerEvent[] = [];
    // A line cut short by a crash is skipped; the next append starts on a new line.
    for (const line of raw.split("\n")) { if (line) { try { out.push(JSON.parse(line) as PlannerEvent); } catch { /* harmless: Patrol tells of a damaged line in this file */ } } }
    return out;
  }

  const meta = (project: string): PlannerMeta => {
    const m = readJson<PlannerMeta>(metaFile(project));
    // There was a third position, "patrol": hanging work is Patrol's now, in both modes.
    if (m && (m.mode?.is as string) === "patrol") delete m.mode;
    const used = Math.max(0, ...[...load(project).keys()].map((id) => Number(id.slice(1)) || 0));
    return { dismissed: [], ...m, nextTask: Math.max(m?.nextTask ?? 1, used + 1) };
  };

  return {
    /** Copies: a caller may change them freely until `put`. Oldest first. */
    list: (project: string): PlannerTask[] => [...load(project).values()].sort((a, b) => a.createdAt - b.createdAt || Number(a.id.slice(1)) - Number(b.id.slice(1))).map((t) => structuredClone(t)),
    get: (project: string, id: string): PlannerTask | undefined => { const t = load(project).get(id); return t && structuredClone(t); },
    put(t: PlannerTask): void {
      writeJson(taskFile(t.project, t.id), t);
      load(t.project).set(t.id, structuredClone(t));
    },
    newTaskId(project: string): string {
      const m = meta(project);
      writeJson(metaFile(project), { ...m, nextTask: m.nextTask + 1 });
      return `t${m.nextTask}`;
    },
    meta,
    patchMeta(project: string, patch: Partial<PlannerMeta>): void { writeJson(metaFile(project), { ...meta(project), ...patch }); },
    run: (scope: string): PlannerRunRecord | undefined => readJson<PlannerRunRecord>(runFile(scope)),
    putRun(r: PlannerRunRecord): void { writeJson(runFile(r.scope), r); },
    /** Make the folder for the reports of a scope's runs. True when it was not there. */
    startRunReports(scope: string): boolean { return mkdirSync(reportsDir(scope), { recursive: true }) !== undefined; },
    /** When the runs began whose reports are kept, newest first. */
    runReports: (scope: string): number[] => (existsSync(reportsDir(scope)) ? readdirSync(reportsDir(scope)) : []).flatMap((f) => (/^\d+\.json$/.test(f) ? [parseInt(f, 10)] : [])).sort((a, b) => b - a),
    /** Undefined when it is not kept; throws when it is there and cannot be read. */
    runReport(scope: string, startedAt: number): PlannerRunReport | undefined {
      const file = reportFile(scope, startedAt);
      if (!existsSync(file)) return undefined;
      const r = readJson<PlannerRunReport>(file);
      if (r?.run?.startedAt !== startedAt || !Array.isArray(r.goals)) throw new Error(`${file} cannot be read`);
      return r;
    },
    putRunReport(r: PlannerRunReport): void { writeJson(reportFile(r.run.scope, r.run.startedAt), r); },
    dropRunReport(scope: string, startedAt: number): void { rmSync(reportFile(scope, startedAt), { force: true }); },
    append(e: Omit<PlannerEvent, "seq">): PlannerEvent {
      const file = eventsFile(e.project);
      let seq = lastSeq.get(e.project);
      let lead = "";
      if (seq === undefined) {
        seq = readEvents(e.project).at(-1)?.seq ?? 0;
        if (existsSync(file) && !readFileSync(file, "utf-8").endsWith("\n")) lead = "\n";
      }
      const full: PlannerEvent = { seq: seq + 1, ...e };
      mkdirSync(dirname(file), { recursive: true });
      appendFileSync(file, `${lead}${JSON.stringify(full)}\n`);
      lastSeq.set(e.project, full.seq);
      return full;
    },
    /** Oldest first; `limit` keeps the newest ones. */
    events(project: string, q: EventQuery = {}): PlannerEvent[] {
      const all = readEvents(project).filter((e) => (q.since === undefined || e.at >= q.since) && (q.until === undefined || e.at < q.until)
        && (q.task === undefined || e.task === q.task) && (q.goal === undefined || e.goal === q.goal))
        // An entry can be written after a later one (a send that the crew answered at once).
        .sort((a, b) => a.at - b.at);
      return q.limit ? all.slice(-q.limit) : all;
    },
    goals: (scope: string): PlannerGoal[] => readJson<{ goals: PlannerGoal[] }>(goalsFile(scope))?.goals ?? [],
    /** Goal ids are unique over all scopes: a project may join or leave a group and its links must still mean the same. */
    newGoalId(): string {
      const d = join(roots.docsRoot, "goals");
      let max = 0;
      for (const f of existsSync(d) ? readdirSync(d) : []) {
        if (!f.endsWith(".json")) continue;
        const goals = readJson<{ goals: PlannerGoal[] }>(join(d, f))?.goals;
        if (!goals) throw new Error(`${join(d, f)} cannot be read; no goal was made`);
        for (const g of goals) max = Math.max(max, Number(g.id.slice(1)) || 0);
      }
      return `g${max + 1}`;
    },
    removeGoal(scope: string, id: string): void {
      const goals = readJson<{ goals: PlannerGoal[] }>(goalsFile(scope))?.goals;
      if (goals?.some((g) => g.id === id)) writeJson(goalsFile(scope), { scope, goals: goals.filter((g) => g.id !== id) });
    },
    putGoal(g: PlannerGoal): void {
      const file = goalsFile(g.scope);
      // Never write over goals that cannot be read: they are the operator's document.
      if (existsSync(file) && !readJson(file)) throw new Error(`${file} cannot be read; goals were not changed`);
      const goals = readJson<{ goals: PlannerGoal[] }>(file)?.goals ?? [];
      const i = goals.findIndex((x) => x.id === g.id);
      if (i < 0) goals.push(g); else goals[i] = g;
      writeJson(file, { scope: g.scope, goals });
    },
  };
}

export type PlannerStore = ReturnType<typeof createPlannerStore>;
