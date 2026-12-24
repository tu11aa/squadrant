// #1298: what the Claude hooks do for a session that holds a task. Best effort, and nothing at all for any other
// session: the environment is looked at before the config, the config before the daemon.
import { withBudget } from "@squadrant/core";
import { commanderOn } from "./planner-client.js";

const BUDGET_MS = 1500;
/** The starts after which the model may no longer know its task. */
const REMIND_AFTER = new Set(["resume", "compact", "clear"]);

/** Tools that send a prompt to their own session later. */
const SCHEDULERS = new Set(["ScheduleWakeup", "CronCreate"]);

/** The session's task as the environment names it, or undefined. */
function held(env: NodeJS.ProcessEnv): { project: string; task?: string; crewTaskId?: string } | undefined {
  if (env.SQUADRANT_CREW_TASK_ID && env.SQUADRANT_CREW_PROJECT) return { project: env.SQUADRANT_CREW_PROJECT, crewTaskId: env.SQUADRANT_CREW_TASK_ID };
  if (env.SQUADRANT_PLANNER_TASK && env.SQUADRANT_SIDE_PROJECT) return { project: env.SQUADRANT_SIDE_PROJECT, task: env.SQUADRANT_PLANNER_TASK };
  return undefined;
}

/** Returns text for the session's context, "" when there is none. */
export async function plannerHook(
  sub: string, payload: unknown, env: NodeJS.ProcessEnv, call: (req: unknown) => Promise<unknown>, on: (project: string) => boolean = commanderOn,
): Promise<string> {
  const p = (payload ?? {}) as { prompt?: unknown; source?: unknown; agent_id?: unknown; tool_name?: unknown; tool_input?: { prompt?: unknown } };
  // A prompt the session schedules for itself comes back later looking like a typed one.
  const schedules = sub === "pre-tool-use" && SCHEDULERS.has(String(p.tool_name)) && typeof p.tool_input?.prompt === "string" && !!p.tool_input.prompt.trim();
  if (sub !== "prompt-submit" && sub !== "session-start" && !schedules) return "";
  if (p.agent_id !== undefined && !schedules) return "";
  try {
    const mine = held(env);
    if (mine && on(mine.project)) {
      if (schedules) { await withBudget(() => call({ kind: "planner-scheduled", ...mine, text: p.tool_input!.prompt }), BUDGET_MS); return ""; }
      if (sub === "prompt-submit") { await withBudget(() => call({ kind: "planner-prompted", ...mine, text: typeof p.prompt === "string" ? p.prompt : "" }), BUDGET_MS); return ""; }
      if (!REMIND_AFTER.has(String(p.source))) return "";
      const text = await withBudget(() => call({ kind: "planner-remind", ...mine }), BUDGET_MS);
      return typeof text === "string" ? text : "";
    }
    if (sub === "session-start" && p.source === "compact" && env.SQUADRANT_COMMANDER === "1") return "Your context was compacted. You keep nothing in it: call planner_status before you answer anything about the project.";
  } catch { /* a hook never holds a session up */ }
  return "";
}
