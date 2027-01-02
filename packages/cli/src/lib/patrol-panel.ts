// What the Patrol tab reads and does, as the operator: the dashboard is theirs.
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createPatrolPanel } from "@squadrant/patrol";
import { patrolReports, patrolRoot, stateRoot, type DashboardPanel, type PlannerAction, type PlannerActor } from "@squadrant/shared";
import { startGoBack } from "./daemon-job.js";
import { patrolAct, patrolList, patrolShow, patrolState, realPatrol, type PatrolDeps, type Who } from "./patrol-actions.js";
import { startPatrolRun } from "./patrol-host.js";

const BOARD: PlannerActor = { role: "operator", via: "board" };

export function patrolPanel(o: { cliBin: string; reveal(path: string): unknown; deps?: PatrolDeps; reports?: string }): DashboardPanel {
  const who: Who = { by: BOARD };
  // Run now starts a run of its own, so the page answers at once and sees it end.
  const d = (): PatrolDeps => o.deps ?? { ...realPatrol(async () => { startPatrolRun(o.cliBin); return { found: 0, did: [] }; }), back: (confirm) => startGoBack(o.cliBin, confirm) };
  return createPatrolPanel({
    status: () => patrolState(d(), who),
    list: (q) => patrolList(q, who, d()),
    fault: (id) => patrolShow(id, who, d()),
    async act(action, input) {
      const text = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
      switch (action) {
        case "switch": return patrolAct(input.on === true ? { type: "on" } : { type: "off", ...(input.confirm === true ? { confirm: true } : {}) }, who, d());
        case "run": {
          const r = await patrolAct({ type: "run" }, who, d());
          return { ok: r.ok, message: r.ok ? "Looking at everything…" : r.message };
        }
        case "ignore": return patrolAct({ type: "ignore", fault: text("fault"), why: text("why") }, who, d());
        case "set": {
          const n = (k: string) => (typeof input[k] === "number" ? { [k]: input[k] as number } : {});
          return patrolAct({ type: "set", ...n("every"), ...n("healers"), ...n("perDay"), ...(typeof input.updates === "boolean" ? { updates: input.updates } : {}), ...(typeof input.autoFix === "boolean" ? { autoFix: input.autoFix } : {}) }, who, d());
        }
        case "back": return patrolAct({ type: "back", ...(input.confirm === true ? { confirm: true } : {}) }, who, d());
        case "heal": return patrolAct({ type: "heal", fault: text("fault") }, who, d());
        // The same door as the board: an answer here is the operator's own.
        case "accept": case "leave": {
          const { fault } = patrolShow(text("fault"), who, d());
          if (!fault.heal?.task) return { ok: false, message: "It has no card any more." };
          const card: PlannerAction = { type: action === "accept" ? "task.accept-plan" : "task.drop", id: fault.heal.task };
          return { ok: true, message: ((await d().call({ kind: "planner-do", project: fault.heal.project, action: card, by: BOARD })) as { message: string }).message };
        }
        case "report": {
          const dir = o.reports ?? patrolReports();
          const last = existsSync(dir) ? readdirSync(dir).filter((f) => /^\d{4}-\d\d-\d\d\.md$/.test(f)).sort().at(-1) : undefined;
          if (!last) return { ok: false, message: "No report was written yet: it comes with the first fault." };
          await o.reveal(join(dir, last));
          return { ok: true, message: `Shown in Finder: ${last}` };
        }
        case "evidence": {
          const { fault } = patrolShow(text("fault"), who, d());
          const dir = join(patrolRoot(stateRoot()), "evidence", fault.id);
          if (!existsSync(dir)) return { ok: false, message: "No evidence was kept for it." };
          await o.reveal(dir);
          return { ok: true, message: "Opened the evidence folder." };
        }
        default: return { ok: false, message: "No such action." };
      }
    },
  });
}
