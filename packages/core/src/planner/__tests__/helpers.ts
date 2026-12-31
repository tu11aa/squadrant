import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PlannerAction, PlannerActor, PlannerLooseSession, PlannerTask, PlannerWorkflowStep, SessionLight, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import { buildBoard, columnOf, lightOf, waitingOf, type SessionFacts } from "../board.js";
import { createPlannerEngine } from "../engine.js";
import { createPlannerStore } from "../store.js";

export const OP: PlannerActor = { role: "operator", via: "cli" };
export const CMD: PlannerActor = { role: "commander", via: "mcp" };
export const captain = (task: string): PlannerActor => ({ role: "captain", via: "mcp", task });

/** Wednesday 23 December 2026, 09:00 local. */
export const WED = new Date(2026, 11, 23, 9).getTime();

/** Steps before review with the review automatic mode asks for. */
export const REVIEWED = { pre: [{ name: "Review", run: "true", timeoutMs: 1000, review: true as const }], steps: [{ name: "Merge", run: "true", timeoutMs: 1000 }] };

/** The same in a project that stacks the pull requests of a goal (t94). */
export const STACKED = { pre: [...REVIEWED.pre, { name: "Stack", run: "true", timeoutMs: 1000, stack: true as const }], steps: [{ name: "Ask for a review", run: "true", timeoutMs: 1000 }] };

/** A real store and engine; only the clock and what sessions do are set by the test. */
export function world() {
  const root = mkdtempSync(join(tmpdir(), "planner-"));
  const store = createPlannerStore({ stateRoot: join(root, "state"), docsRoot: join(root, "docs") });
  const GROUP: Record<string, string> = { alpha: "group:shop", beta: "group:shop", solo: "project:solo" };
  const w = { group: GROUP, now: WED, lights: {} as Record<string, SessionLight>, crews: {} as Record<string, TaskRecord>, loose: [] as PlannerLooseSession[], copies: [] as string[], worktrees: [] as string[], workflow: undefined as { pre?: PlannerWorkflowStep[]; steps: PlannerWorkflowStep[] } | undefined };
  const activity = (t: PlannerTask): SessionActivity | undefined => {
    const l = w.lights[t.id];
    const a = l && ({ starting: "starting", working: "busy", idle: "idle", needs: "waiting", closed: "ended" } as const)[l as "idle"];
    return a ? { paneKey: t.id, agent: "claude", project: t.project, role: "crew", sessionId: "s", pid: 1, procStart: null, activity: a, source: "hook", at: w.now } : undefined;
  };
  const factsOf = (t: PlannerTask): SessionFacts => ({ activity: activity(t), crew: t.holder?.crewTaskId ? w.crews[t.holder.crewTaskId] : undefined });
  const engine = createPlannerEngine({
    store, now: () => w.now,
    scopeOf: (p) => GROUP[p], projectsOf: (s) => Object.keys(GROUP).filter((p) => GROUP[p] === s),
    view: (t) => { const f = factsOf(t); const light = lightOf(t, f); const waiting = waitingOf(t, light, f, t.parent ? store.get(t.project, t.parent) : undefined); return { light, column: columnOf(t, waiting), waiting }; },
    loose: () => w.loose, workflow: () => w.workflow,
    copy: (t, what, e) => { w.copies.push(`${t.id} ${what}${e ? ` ${e.from}: ${e.text}` : ""}`); },
  });
  const act = (a: PlannerAction, by: PlannerActor = OP, project = "alpha") => { w.now += 1000; return engine.apply(project, a, by); };
  const get = (id: string, project = "alpha") => store.get(project, id)!;
  const board = (projects = ["alpha"]) => buildBoard({
    now: w.now, projects: projects.map((name) => ({ name, scope: GROUP[name] })), tasks: projects.flatMap((p) => store.list(p)),
    goals: [...new Set(projects.map((p) => GROUP[p]))].flatMap((s) => store.goals(s)), factsOf, loose: w.loose, isWorktree: (dir) => w.worktrees.includes(dir),
    stacks: () => !!w.workflow?.pre?.some((s) => s.stack),
  });
  const card = (id: string) => board().tasks.find((t) => t.id === id)!;
  /** What the runtime does after a start effect: holder known, session up, task picked up. */
  const run = (id: string, role: "captain" | "crew" = "captain", extra: object = {}) => {
    engine.internal.holder("alpha", id, { role, name: `${id}-x`, agent: "claude", sessionId: `sess-${id}`, startedBy: OP, startedAt: w.now, ...(role === "crew" ? { crewTaskId: `crew-${id}` } : { side: `${id}-x` }), ...extra });
    engine.internal.stepOk("alpha", id, "start");
    engine.internal.stepOk("alpha", id, "pickup");
    w.lights[id] = "working";
    if (role === "crew") w.crews[`crew-${id}`] = crewRecord(`crew-${id}`, "working");
  };
  return { w, store, engine, act, get, board, card, run, root };
}

export const crewRecord = (id: string, state: TaskRecord["state"], extra: Partial<TaskRecord> = {}): TaskRecord => ({
  id, name: id, project: "alpha", provider: "claude", mode: "interactive", state, task: "x", createdAt: WED, lastHeartbeat: WED, lastEvent: "x", heartbeatBudgetMs: 1, attempts: [], ...extra,
});
