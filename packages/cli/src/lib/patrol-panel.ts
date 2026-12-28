// What the Patrol tab reads and does, as the operator: the dashboard is theirs.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { createPatrolPanel } from "@squadrant/patrol";
import { patrolRoot, stateRoot, type DashboardPanel, type PlannerActor } from "@squadrant/shared";
import { patrolAct, patrolList, patrolShow, patrolState, realPatrol, type PatrolDeps, type Who } from "./patrol-actions.js";
import { startPatrolRun } from "./patrol-host.js";

const BOARD: PlannerActor = { role: "operator", via: "board" };

export function patrolPanel(o: { cliBin: string; reveal(path: string): unknown; deps?: PatrolDeps }): DashboardPanel {
  const who: Who = { by: BOARD };
  // Run now starts a run of its own, so the page answers at once and sees it end.
  const d = () => o.deps ?? realPatrol(async () => { startPatrolRun(o.cliBin); return { found: 0, did: [] }; });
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
        case "every": return patrolAct({ type: "set", every: Number(input.minutes) }, who, d());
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
