// #1298: what the Claude hooks do for a session that holds a task. Best effort, and nothing at all for any other
// session: the environment is looked at before the config, the config before the daemon.
import { withBudget } from "@squadrant/core";
import { commanderOn } from "./planner-client.js";

const BUDGET_MS = 1500;
/** The starts after which the model may no longer know its task. */
const REMIND_AFTER = new Set(["resume", "compact", "clear"]);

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
  const p = (payload ?? {}) as { prompt?: unknown; source?: unknown; agent_id?: unknown };
  if (p.agent_id !== undefined || (sub !== "prompt-submit" && sub !== "session-start")) return "";
  try {
    const mine = held(env);
    if (mine && on(mine.project)) {
      if (sub === "prompt-submit") { await withBudget(() => call({ kind: "planner-prompted", ...mine, text: typeof p.prompt === "string" ? p.prompt : "" }), BUDGET_MS); return ""; }
      if (!REMIND_AFTER.has(String(p.source))) return "";
      const text = await withBudget(() => call({ kind: "planner-remind", ...mine }), BUDGET_MS);
      return typeof text === "string" ? text : "";
    }
    if (sub === "session-start" && p.source === "compact" && env.SQUADRANT_COMMANDER === "1") return "Your context was compacted. You keep nothing in it: call planner_status before you answer anything about the project.";
  } catch { /* a hook never holds a session up */ }
  return "";
}
