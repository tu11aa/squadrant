// #1298: the planner's daemon requests. `planner-board` is the one read and `planner-do` the one door; the rest is
// how the CLI and the hooks report a session squadrant itself opens. None of those can end or answer a task.
// Everything here came over a socket: a bad request is refused with a sentence and changes nothing.
import type { PlannerHolder } from "@squadrant/shared";
import type { DaemonContext } from "../daemon/context.js";
import { parseDay } from "./days.js";

type Msg = Record<string, unknown>;

function text(m: Msg, k: string): string {
  const v = m[k];
  if (typeof v !== "string" || !v) throw new Error(`${String(m.kind)}: '${k}' must be a non-empty text`);
  return v;
}
const optional = (m: Msg, k: string): string | undefined => (m[k] === undefined ? undefined : text(m, k));
function number(m: Msg, k: string): number | undefined {
  const v = m[k];
  if (v === undefined) return undefined;
  if (typeof v !== "number" || !Number.isFinite(v)) throw new Error(`${String(m.kind)}: '${k}' must be a number`);
  return v;
}

const HOLDER_TEXT = ["name", "agent", "model", "sessionId", "side", "cwd"] as const;
function holder(m: Msg): Omit<PlannerHolder, "startedBy" | "startedAt"> {
  const h = (typeof m.holder === "object" && m.holder ? m.holder : {}) as Msg;
  if (h.role !== "captain" && h.role !== "crew") throw new Error("planner-holder: 'role' must be captain or crew");
  const out: Msg = { role: h.role };
  for (const k of HOLDER_TEXT) if (h[k] !== undefined) out[k] = text({ ...h, kind: m.kind }, k);
  text({ ...out, kind: m.kind }, "name");
  text({ ...out, kind: m.kind }, "agent");
  return out as unknown as Omit<PlannerHolder, "startedBy" | "startedAt">;
}

export function plannerRequest(ctx: Pick<DaemonContext, "planner">, m: Msg): unknown {
  const p = ctx.planner;
  if (!p) throw new Error("this daemon keeps no task records");
  const ok = { ok: true };
  switch (m.kind) {
    // ── Patrol's run: what only the daemon knows, and what it found (checked here again before a repair) ──
    case "patrol-facts": return p.patrolFacts();
    case "patrol-quiet": return { steps: p.runningSteps() };
    case "patrol-findings": {
      if (!Array.isArray(m.findings)) throw new Error("patrol-findings: 'findings' must be a list");
      return p.patrolFindings(m.findings as Parameters<typeof p.patrolFindings>[0], m.facts as Parameters<typeof p.patrolFindings>[1]);
    }
    // ── healing: what a healer reports, and who asks for one ──
    case "patrol-cause": return p.heal.cause(text(m, "project"), m.by, { fault: text(m, "fault"), is: text(m, "is"), title: text(m, "title"), text: text(m, "text"), commit: optional(m, "commit") });
    case "patrol-same": return p.heal.same(text(m, "project"), m.by, { fault: text(m, "fault"), as: text(m, "as") });
    case "patrol-heal": return p.heal.next(m.by, text(m, "fault"));
    case "patrol-tell": return p.heal.tell(text(m, "project"), m.by, text(m, "text"));
    case "planner-board": {
      if (m.projects !== undefined && !(Array.isArray(m.projects) && m.projects.every((x) => typeof x === "string"))) throw new Error("planner-board: 'projects' must be a list of names");
      return p.board(m.projects as string[] | undefined);
    }
    case "planner-do": return p.door(text(m, "project"), m.action, m.by);
    case "planner-check": return p.checkCrew(text(m, "project"), text(m, "crewTaskId"), { liveCheck: optional(m, "liveCheck"), noLiveCheck: optional(m, "noLiveCheck"), liveResult: optional(m, "liveResult"), prText: optional(m, "prText"), worktree: optional(m, "worktree"), leftWork: optional(m, "leftWork") });
    case "planner-events": return p.events(text(m, "project"), { since: number(m, "since"), until: number(m, "until"), task: optional(m, "task"), goal: optional(m, "goal"), limit: number(m, "limit") });
    case "planner-settings": return p.settings(text(m, "project"));
    case "planner-run-report": return p.runReport(text(m, "scope"), number(m, "at"));
    case "planner-check-workflow": return p.checkWorkflow(text(m, "project"), typeof m.text === "string" ? m.text : "");
    case "planner-tab": return p.tab(text(m, "project"), text(m, "task"), m.show === true ? "show" : "options");
    case "planner-log": return { path: p.writeLog(text(m, "project"), parseDay(text(m, "day"))) };
    // ── sessions squadrant opens ──
    case "planner-brief": return p.brief(text(m, "project"), text(m, "task"));
    case "planner-crew-starting": return p.crewStarting({ project: text(m, "project"), task: optional(m, "task"), parent: optional(m, "parent"), title: text(m, "title"), text: text(m, "text"), step: optional(m, "step"), by: m.by, internal: m.internal === true });
    case "planner-start-ok": p.startOk(text(m, "project"), text(m, "task")); return ok;
    case "planner-start-failed": p.startFailed(text(m, "project"), text(m, "task"), text(m, "reason")); return ok;
    case "planner-holder": return p.holder(text(m, "project"), text(m, "task"), holder(m), m.inPlace === true);
    case "planner-captain-sent": p.captainSent(text(m, "project"), text(m, "crewTaskId"), text(m, "text"), m.by, typeof m.sentAt === "number" ? m.sentAt : undefined); return ok;
    case "planner-resume-wait": return p.resumeWait(text(m, "project"), text(m, "crewTaskId"));
    // ── hooks ──
    case "planner-prompted": p.prompted(text(m, "project"), { task: optional(m, "task"), crewTaskId: optional(m, "crewTaskId"), text: typeof m.text === "string" ? m.text : "" }); return ok;
    case "planner-inbox": return p.drain(optional(m, "project"), { task: optional(m, "task"), crewTaskId: optional(m, "crewTaskId") }) ?? ok;
    case "planner-remind": return p.remind(text(m, "project"), { task: optional(m, "task"), crewTaskId: optional(m, "crewTaskId") }) ?? null;
    default: throw new Error(`unknown request '${String(m.kind)}'`);
  }
}
