// packages/cli/src/lib/session-activity-report.ts
//
// #1178: a squadrant hook reports its session's lifecycle (captains too) into the daemon's activity tracker.
// Shared by `squadrant hooks claude <sub>` and the PermissionRequest gate (`squadrant gate claude
// permission-request`, #782), which owns that event; kept out of hooks.ts because hooks.ts imports gate.ts.
import { sendRequest, withBudget, projectForPath } from "@squadrant/core";
import type { HookEvent, HookSignal } from "@squadrant/core";
import { loadConfig, DAEMON_SOCK_PATH } from "@squadrant/shared";
import { summarizeToolInput } from "@squadrant/agents";
import { thisHookIsChildClaude } from "./captain-own-session.js";
import { reportPart } from "./cli-failure.js";

/** Hook sub-command → the activity event it reports (#1178). */
const ACTIVITY_HOOK_EVENTS: Record<string, HookEvent> = {
  "session-start": "SessionStart", "session-end": "SessionEnd", "stop-failure": "StopFailure",
  "permission-request": "PermissionRequest", "prompt-submit": "UserPromptSubmit", stop: "Stop",
};

/** Cap on the whole activity report — a slow daemon must never hold a Claude hook open. */
export const ACTIVITY_REPORT_BUDGET_MS = 1500;

/**
 * Pure. #1178 hook hygiene for the native session-activity report. Returns the signal to send, or
 * null when this invocation must report nothing:
 *   - not a squadrant pane (env-gated: SQUADRANT_ROLE=captain, the crew env pair, a session that holds a task, or a captain without one);
 *   - a subagent's event (`agent_id` on the payload) — it is not the session's turn;
 *   - another agent running Claude's hooks (Cursor / Copilot payload shapes, or no `session_id`);
 *   - a sub-command that is not a session-activity event.
 * `captainProject` is resolved by the caller (captainProjectForHook) because it needs config.
 */
export function buildActivityHookSignal(
  sub: string, payload: unknown, env: NodeJS.ProcessEnv, captainProject: string | null | undefined, now: number,
): (Omit<HookSignal, "kind">) | null {
  const event = ACTIVITY_HOOK_EVENTS[sub];
  if (!event) return null;
  if (typeof payload !== "object" || payload === null) return null;
  const p = payload as Record<string, unknown>;
  if (p.agent_id !== undefined) return null; // subagent
  if (p.cursor_version !== undefined || p.conversation_id !== undefined || p.workspace_roots !== undefined) return null; // Cursor
  if (typeof p.hook_event_name === "string" && p.hook_event_name !== event) return null; // Copilot / foreign naming
  if (typeof p.session_id !== "string" || !p.session_id) return null;

  const taskId = env.SQUADRANT_CREW_TASK_ID;
  const crewProject = env.SQUADRANT_CREW_PROJECT;
  let role: "captain" | "crew" | "task";
  let project: string;
  let paneKey: string;
  if (taskId && crewProject) { role = "crew"; project = crewProject; paneKey = env.SQUADRANT_PANE_KEY || `crew:${taskId}`; }
  else if (env.SQUADRANT_PLANNER_TASK && env.SQUADRANT_SIDE_PROJECT) { role = "task"; project = env.SQUADRANT_SIDE_PROJECT; paneKey = `task:${project}/${env.SQUADRANT_PLANNER_TASK}`; }
  else if (env.SQUADRANT_SIDE_ROLE === "captain" && env.SQUADRANT_SIDE_PROJECT && env.SQUADRANT_PANE_KEY) { role = "task"; project = env.SQUADRANT_SIDE_PROJECT; paneKey = env.SQUADRANT_PANE_KEY; }
  else if (env.SQUADRANT_ROLE === "captain" && captainProject) { role = "captain"; project = captainProject; paneKey = env.SQUADRANT_PANE_KEY || `captain:${captainProject}`; }
  else return null;

  const detail =
    event === "SessionEnd" ? (typeof p.reason === "string" ? p.reason : undefined) :
    event === "StopFailure" ? (typeof p.error === "string" ? p.error : typeof p.error_details === "string" ? p.error_details : undefined) :
    event === "PermissionRequest" ? (typeof p.tool_name === "string" ? summarizeToolInput(p.tool_name, p.tool_input).replace(/\s+/g, " ") : undefined) :
    undefined;
  return {
    at: now, paneKey, agent: "claude", project, role, event, sessionId: p.session_id,
    ...(typeof p.source === "string" ? { source: p.source } : {}),
    ...(detail ? { detail } : {}),
  };
}

/**
 * The captain's project for a hook. The pane key squadrant injected at launch (`captain:<project>`) names it
 * directly; otherwise match the cwd, also when it and the configured path differ only by symlinks (#1186 F0:
 * `process.cwd()` is the realpath, e.g. `/private/var/...`, while config may hold `/var/...`).
 */
export function captainProjectForHook(
  env: NodeJS.ProcessEnv, cwd: string, projects: Record<string, { path: string }>, isChildSession = false,
): string | null {
  if (isChildSession) return null; // #1199: a child `claude` inherits the captain env; it must not rebind the captain pane
  const fromKey = /^captain:(.+)$/.exec(env.SQUADRANT_PANE_KEY ?? "")?.[1];
  if (fromKey && projects[fromKey]) return fromKey;
  return projectForPath(cwd, projects);
}

/** Fire-and-forget (budgeted) report to the daemon. Never throws; a down daemon just means no report. */
const untold = (error: unknown): void => reportPart("hooks", "what a session does was not told to the daemon", error);

export async function reportSessionActivity(sub: string, payload: unknown): Promise<void> {
  try {
    let captainProject: string | null | undefined;
    if (process.env.SQUADRANT_ROLE === "captain" && !process.env.SQUADRANT_CREW_TASK_ID) {
      captainProject = captainProjectForHook(process.env, process.cwd(), loadConfig().projects, thisHookIsChildClaude());
    }
    const signal = buildActivityHookSignal(sub, payload, process.env, captainProject, Date.now());
    // #1460: the SessionStart of a child would take the pane from its parent, and its end would close the card.
    if (!signal || thisHookIsChildClaude()) return;
    await withBudget(() => sendRequest(DAEMON_SOCK_PATH, { kind: "session-activity", signal }), ACTIVITY_REPORT_BUDGET_MS, untold);
  } catch (error) { untold(error); /* never block the session */ }
}
