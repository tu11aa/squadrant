// t35: carries out what automatic.ts decides, keeps the record of the run, and holds starts back when the machine or
// the model API cannot take more. Everything it changes goes through the door, as the daemon and marked automatic.
import type { PlannerAction, PlannerGoal, PlannerRunView, PlannerSettings, PlannerTask, SessionLight } from "@squadrant/shared";
import { AUTO_ANSWER, autoPlan, type AutoStep } from "./automatic.js";
import { hasEnded, inSetup } from "./board.js";
import type { TaskView } from "./engine.js";
import type { Power, PowerState } from "./power.js";
import { writeRunReport, type ReportInput } from "./report.js";
import type { PlannerRunRecord, PlannerStore } from "./store.js";

export interface AutoRunDeps {
  store: PlannerStore;
  docsRoot: string;
  now(): number;
  log(line: string): void;
  projects(): string[];
  scopeOf(project: string): string;
  view(t: PlannerTask): TaskView;
  /** Through the door, as automatic mode. */
  act(project: string, action: PlannerAction): void;
  /** Does the project's done.yaml still have its review step? */
  reviewed(project: string): boolean;
  settings(): Pick<PlannerSettings, "sessions" | "keepAwake">;
  power?: Power;
  toOperator(project: string, task: string | undefined, text: string): void;
}

const API_WITHIN_MS = 10 * 60_000;
const API_PAUSE_MS = 30 * 60_000;
const POWER_EVERY_MS = 60_000;
const LOW_BATTERY = 20;
/** Of the session itself, not of the API: a longer pause changes nothing about these. */
const ITS_OWN = /invalid_request|max_output_tokens/i;
const AT_WORK: readonly SessionLight[] = ["starting", "working"];

export function createAutoRun(deps: AutoRunDeps) {
  const { store } = deps;
  const automatic = (project: string) => store.meta(project).mode?.is === "automatic";
  const event = (r: PlannerRunView, kind: "run.started" | "run.paused" | "run.ended", text: string) =>
    store.append({ at: deps.now(), project: r.project, kind, text, by: { role: "daemon", via: "automatic" } });
  const scopes = () => [...new Set(deps.projects().map(deps.scopeOf))];
  const inScope = (scope: string) => deps.projects().filter((p) => deps.scopeOf(p) === scope);

  /** Sessions at work on this machine, over all projects. One that waits for a person is not. */
  function atWork(): number {
    return deps.projects().flatMap((p) => store.list(p)).filter((t) => {
      if (hasEnded(t) || (!t.setup && !t.holder)) return false;
      if (inSetup(t)) return true;
      const v = deps.view(t);
      // An idle one with a message on its way is about to work.
      return !v.waiting && (AT_WORK.includes(v.light) || (v.light === "idle" && t.messages.some((m) => m.state === "pending")));
    }).length;
  }

  // ── trouble with the model API ─────────────────────────────────────────────

  const failures = new Map<string, number>();
  let pausedUntil = 0;
  /** A turn of this task's session died on an API error. */
  function turnFailed(t: PlannerTask, error: string): void {
    if (ITS_OWN.test(error) || !scopes().some((s) => { const r = store.run(s); return r && !r.endedAt; })) return;
    const now = deps.now();
    failures.set(`${t.project}/${t.id}`, now);
    for (const [k, at] of failures) if (now - at > API_WITHIN_MS) failures.delete(k);
    if (failures.size < 2 || now < pausedUntil) return;
    pausedUntil = now + API_PAUSE_MS;
    failures.clear();
    const why = `two sessions failed on errors of the model API (last: ${error.replace(/\s+/g, " ").slice(0, 120)})`;
    for (const s of scopes()) {
      const r = store.run(s);
      if (!r || r.endedAt) continue;
      store.putRun({ ...r, pausedUntil, pausedWhy: why });
      event(r, "run.paused", `Nothing new is started for ${API_PAUSE_MS / 60_000} minutes: ${why}`);
      deps.toOperator(r.project, undefined, `Automatic mode starts nothing new for ${API_PAUSE_MS / 60_000} minutes: ${why}. What is at work goes on.`);
    }
  }

  // ── the machine ────────────────────────────────────────────────────────────

  let power: PowerState | undefined;
  let powerAt = 0;
  let toldBattery = false;
  function machine(active: PlannerRunView | undefined, now: number): void {
    deps.power?.keep(!!active && deps.settings().keepAwake);
    if (!active || !deps.power || now - powerAt < POWER_EVERY_MS) return;
    powerAt = now;
    deps.power.read().then((p) => {
      power = p;
      if (!p?.onBattery) { toldBattery = false; return; }
      if (toldBattery) return;
      toldBattery = true;
      event(active, "run.paused", `The machine runs on battery (${p.percent} %); under ${LOW_BATTERY} % nothing new is started`);
      deps.toOperator(active.project, undefined, `Automatic mode is at work and the machine runs on battery (${p.percent} %). Under ${LOW_BATTERY} % nothing new is started.`);
    }).catch((e: Error) => deps.log(`planner: the battery could not be read: ${e.message}`));
  }
  const low = () => !!power?.onBattery && power.percent < LOW_BATTERY;

  // ── carrying it out ────────────────────────────────────────────────────────

  function actionOf(s: AutoStep): PlannerAction {
    const t = store.get(s.project, s.task)!;
    switch (s.do) {
      case "accept": return { type: "task.accept-plan", id: t.id };
      case "answer": return { type: "task.answer", id: t.id, text: AUTO_ANSWER, ...(t.question ? { askedAt: t.question.askedAt } : {}) };
      case "park": return { type: "task.park", id: t.id, reason: s.reason };
      case "done":
        if (t.finished?.check?.code && !deps.reviewed(t.project)) throw new Error(`the done.yaml of ${t.project} has no review step any more`);
        return { type: "task.done", id: t.id };
      // Nobody judged it: a captain finds out how hard it is, and the run does not depend on a commander that may not be there.
      case "start": return { type: "task.start", id: t.id, ...(t.difficulty || (t.holder && t.holder.role !== "session") ? {} : { as: "captain" as const }) };
    }
  }
  const DOING = { accept: "accept its plan", answer: "answer its question", done: "mark it done", start: "start it", park: "park it" } as const;
  function carry(s: AutoStep): void {
    try { deps.act(s.project, actionOf(s)); } catch (e) {
      const why = (e as Error).message;
      deps.log(`planner: automatic mode could not ${DOING[s.do]}: ${s.project}/${s.task}: ${why}`);
      // The same refusal would come with every tick: a person looks at it once.
      if (s.do !== "park") carry({ project: s.project, task: s.task, do: "park", reason: `automatic mode could not ${DOING[s.do]}: ${why}` });
    }
  }

  const goalsThatGo = (scope: string): PlannerGoal[] => store.goals(scope).filter((g) => g.state === "open" && g.run?.goAt).sort((a, b) => a.run!.place - b.run!.place);

  function tick(): void {
    const now = deps.now();
    let active: PlannerRunView | undefined;
    for (const scope of scopes()) {
      const on = inScope(scope).filter(automatic);
      const was = store.run(scope);
      if (!on.length && (!was || was.endedAt)) continue;
      const plan = autoPlan({ goals: goalsThatGo(scope), tasks: inScope(scope).flatMap((p) => store.list(p)), view: deps.view, automatic: (p) => on.includes(p) });
      const run = keep(scope, on, was, plan.active, plan.steps.length > 0, now);
      if (run && !run.endedAt) active ??= run;
      const starts = plan.steps.filter((s) => s.do === "start");
      for (const s of plan.steps) if (s.do !== "start") carry(s);
      if (!starts.length || now < pausedUntil || low()) continue;
      for (const s of starts.slice(0, Math.max(0, deps.settings().sessions - atWork()))) carry(s);
    }
    machine(active, now);
  }

  /** The record of the run follows what the rules see: it begins with an active goal and ends when nothing can move. */
  function keep(scope: string, on: string[], was: PlannerRunRecord | undefined, active: PlannerGoal | undefined, more: boolean, now: number): PlannerRunRecord | undefined {
    if (active) {
      if (was && !was.endedAt) {
        const paused = was.pausedUntil !== undefined && now < was.pausedUntil;
        if (was.active === active.id && (paused || was.pausedUntil === undefined)) { pausedUntil = Math.max(pausedUntil, was.pausedUntil ?? 0); return was; }
        const next: PlannerRunRecord = { ...was, active: active.id };
        if (!paused) { delete next.pausedUntil; delete next.pausedWhy; }
        store.putRun(next);
        return next;
      }
      const r: PlannerRunRecord = { scope, project: on[0], startedAt: now, active: active.id };
      store.putRun(r);
      event(r, "run.started", `Automatic mode begins with the goal ${active.id}: ${active.text}`);
      return r;
    }
    if (!was || was.endedAt || more) return was;
    const { active: _a, pausedUntil: _p, pausedWhy: _w, ...rest } = was;
    const r: PlannerRunRecord = { ...rest, endedAt: now };
    store.putRun(r);
    event(r, "run.ended", on.length ? "Nothing in the run can move without the operator" : "The mode was turned down");
    const said = report(r);
    if (said) deps.toOperator(r.project, undefined, said);
    return store.run(scope);
  }

  /** Write the report; gives its short form. A report that cannot be written must not stop the tick. */
  function report(r: PlannerRunRecord): string | undefined {
    const projects = inScope(r.scope);
    const input: ReportInput = {
      run: r, now: deps.now(), goals: store.goals(r.scope), tasks: projects.flatMap((p) => store.list(p)),
      events: projects.flatMap((p) => store.events(p, { since: r.startedAt })), waiting: (t) => deps.view(t).waiting,
    };
    try {
      const { path, short } = writeRunReport(deps.docsRoot, input);
      store.putRun({ ...r, report: path });
      return short;
    } catch (e) { deps.log(`planner: the report of the run was not written: ${(e as Error).message}`); return undefined; }
  }

  return {
    tick, turnFailed,
    /** For the morning message: the run since the last morning, once. */
    morning(project: string): string | undefined {
      const r = store.run(deps.scopeOf(project));
      if (!r || r.project !== project || (r.endedAt && (r.toldAt ?? 0) >= r.endedAt)) return undefined;
      const told = { ...r, toldAt: deps.now() };
      store.putRun(told);
      return report(told);
    },
    /** Does the operator have nothing to start here? Then no notice asks them to. */
    startsItself: (project: string, g: PlannerGoal) => !!g.run?.goAt && automatic(project),
    runs: (wanted: string[]): PlannerRunView[] => wanted.flatMap((s) => { const r = store.run(s); if (!r) return []; const { toldAt: _t, ...view } = r; return [view]; }),
    stop: () => deps.power?.keep(false),
  };
}
