// The dashboard's Patrol tab. Everything it reads and does is handed in by the CLI host.
import type { DashboardPanel, Fault, PanelActResult, PanelResponse, PanelSummary } from "@squadrant/shared";
import type { ListQuery } from "./list.js";
import { renderPatrolPage } from "./page.js";
import type { PatrolStatus, SeenFault } from "./view.js";

export interface PatrolPanelDeps {
  status(): PatrolStatus;
  list(q: ListQuery): Fault[];
  fault(id: string): SeenFault;
  /** The operator's own click. */
  act(action: string, input: Record<string, unknown>): Promise<PanelActResult>;
}

const json = (v: unknown): PanelResponse => ({ contentType: "application/json", body: JSON.stringify(v) });
const DAY = /^\d{4}-\d\d-\d\d$/;

function summary(s: PatrolStatus): PanelSummary {
  if (!s.on) return { level: "ok", lines: ["Patrol is off."] };
  const broken = s.areas.filter((a) => a.open);
  return {
    level: s.open ? "attention" : "ok",
    ...(s.open ? { badge: s.open } : {}),
    lines: [
      s.open ? `${s.open} open fault${s.open === 1 ? "" : "s"}: ${broken.map((a) => a.area).join(", ")}` : "No open fault.",
      ...(s.lastRun ? [] : ["No run yet."]),
    ],
  };
}

export function createPatrolPanel(d: PatrolPanelDeps): DashboardPanel {
  return {
    id: "patrol",
    title: "Patrol",
    icon: "shield",
    order: 30,
    summary: () => summary(d.status()),
    page: () => renderPatrolPage(),
    get(path, query) {
      if (path === "data") {
        const day = (k: string) => { const v = query.get(k); return v && DAY.test(v) ? v : undefined; };
        const q: ListQuery = {
          ...(day("from") ? { from: day("from")! } : {}), ...(day("to") ? { to: day("to")! } : {}),
          ...(query.get("search") ? { search: query.get("search")! } : {}),
        };
        return json({ status: d.status(), faults: d.list(q) });
      }
      if (path.startsWith("fault/")) {
        try { return json(d.fault(path.slice("fault/".length))); } catch { /* harmless: no such fault, and the reader gets a 404 */ return null; }
      }
      return null;
    },
    async act(action, input) {
      try {
        return await d.act(action, (input && typeof input === "object" ? input : {}) as Record<string, unknown>);
      } catch (e) {
        return { ok: false, message: (e as Error).message };
      }
    },
  };
}
