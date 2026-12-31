// #1298: how the CLI, the MCP server and the hooks talk to the planner: who is asking, and the requests.
import { loadConfig, stateRoot, type PlannerAction, type PlannerActor, type PlannerBoard, type PlannerEvent, type PlannerReply, type PlannerTask } from "@squadrant/shared";
import { CHECK_TIMEOUT_MS, keepHookEntry, resolveCurrentProject } from "@squadrant/core";
import { squadrantdCall } from "./squadrantd-call.js";

/** Set on the CLI runs the daemon starts itself, so they do not report back what the daemon already records. */
export const PLANNER_INTERNAL_ENV = "SQUADRANT_PLANNER_INTERNAL";

/**
 * Who runs this process, from the environment squadrant and the agent set. A process under an agent session is
 * never the operator, whatever it says; the daemon checks the session id against the records once more.
 */
export function plannerActor(via: PlannerActor["via"], word?: string, env: NodeJS.ProcessEnv = process.env): PlannerActor {
  const sessionId = env.CLAUDE_CODE_SESSION_ID;
  const rest = { via, ...(sessionId ? { sessionId } : {}), ...(word ? { word } : {}) };
  if (env.SQUADRANT_CREW_TASK_ID) return { role: "crew", ...rest };
  if (env.SQUADRANT_PLANNER_TASK) return { role: env.SQUADRANT_PLANNER_ROLE === "captain" ? "captain" : "crew", task: env.SQUADRANT_PLANNER_TASK, ...rest };
  if (env.SQUADRANT_ROLE === "captain" && env.SQUADRANT_COMMANDER === "1") return { role: "commander", ...rest };
  // Side sessions and threads run any agent, and codex crews share one server with no variables of their own.
  const agent = Object.keys(env).some((k) => /^SQUADRANT_(SIDE|THREAD|ROLE|AGENT)/.test(k));
  if (sessionId || env.CLAUDECODE || env.AI_AGENT || agent) return { role: "session", ...rest };
  return { role: "operator", ...rest };
}

/** For a command that carries out a click in the dashboard, which is the operator's wherever `dashboard --web` was started: without what `plannerActor` knows a session by. */
export const asOperator = (env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv =>
  Object.fromEntries(Object.entries(env).filter(([k]) => !/^SQUADRANT_(?:CREW|PLANNER|SIDE|THREAD|ROLE|AGENT|COMMANDER)/.test(k) && !["CLAUDE_CODE_SESSION_ID", "CLAUDECODE", "AI_AGENT"].includes(k)));

export function plannerProject(given?: string): string {
  const p = given ?? process.env.SQUADRANT_SIDE_PROJECT ?? process.env.SQUADRANT_CREW_PROJECT ?? resolveCurrentProject(loadConfig());
  if (!p) throw new Error("could not tell the project from this directory; pass --project <name>");
  return p;
}

export const commanderOn = (project: string): boolean => loadConfig().projects[project]?.commander === true;

type Call = (req: unknown, opts?: { timeoutMs?: number }) => Promise<unknown>;

/** Tell the task records that squadrant is about to close a session, so its end is not written down as someone else's doing. */
export async function notePlannerClosing(project: string, crewTaskId?: string): Promise<void> {
  if (!commanderOn(project)) return;
  keepHookEntry(stateRoot(), { project, ...(crewTaskId ? { crewTaskId } : {}), kind: "closing", at: Date.now() });
  await squadrantdCall({ kind: "planner-inbox" }).catch(() => { /* harmless: the entry is on disk, and the daemon looks by itself */ });
}

/** A card that was ended may be closing this crew's session and worktree right now; a resume goes after that. */
export async function waitForPlannerClosing(project: string, crewTaskId: string, call: Call = squadrantdCall, pollMs = 500): Promise<void> {
  if (!commanderOn(project)) return;
  // The daemon gives a closing 60 s.
  for (let waited = 0; waited < 90_000; waited += pollMs) {
    const r = (await call({ kind: "planner-resume-wait", project, crewTaskId }).catch(() => /* harmless: without the daemon there is nothing to wait for */ undefined)) as { wait?: boolean } | undefined;
    if (!r?.wait) return;
    await new Promise((done) => setTimeout(done, pollMs));
  }
  throw new Error("its session is still being closed; try the resume again in a moment");
}

export const plannerDo = async (project: string, action: PlannerAction | unknown, by: PlannerActor, call: Call = squadrantdCall): Promise<PlannerReply> =>
  (await call({ kind: "planner-do", project, action, by }, (action as { type?: unknown } | undefined)?.type === "report.finished" ? { timeoutMs: CHECK_TIMEOUT_MS } : undefined)) as PlannerReply;

export const plannerBoard = async (projects?: string[], call: Call = squadrantdCall): Promise<PlannerBoard> =>
  (await call({ kind: "planner-board", ...(projects ? { projects } : {}) })) as PlannerBoard;

export const plannerEvents = async (project: string, q: { since?: number; until?: number; task?: string; goal?: string; limit?: number } = {}, call: Call = squadrantdCall): Promise<PlannerEvent[]> =>
  (await call({ kind: "planner-events", project, ...q })) as PlannerEvent[];

export const plannerBrief = async (project: string, task: string, call: Call = squadrantdCall): Promise<{ task: PlannerTask; brief: string; /** The branch its own starts from, when that is another card's (t94). */ base?: string }> =>
  (await call({ kind: "planner-brief", project, task })) as { task: PlannerTask; brief: string; base?: string };
