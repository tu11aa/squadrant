// #1298: what the Claude hooks do for a session that holds a task. Best effort, and nothing at all for any other
// session: the environment is looked at before the config, the config before the daemon.
import { keepHookEntry, withBudget, type PlannerHookEntry } from "@squadrant/core";
import { stateRoot } from "@squadrant/shared";
import { commanderOn } from "./planner-client.js";
import { toolCalls } from "./workspace-hook.js";
import { reportPart } from "./cli-failure.js";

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

/**
 * What a person answered in the question dialog. A dialog that was cancelled runs no hook; one that closed by itself
 * says so in its result. When in doubt it is not the operator's word.
 */
function dialogWords(response: unknown): string | undefined {
  const r = (response ?? {}) as { answers?: Record<string, unknown>; afkTimeoutMs?: unknown };
  if (r.afkTimeoutMs !== undefined) return undefined;
  const answers = Object.entries(r.answers ?? {}).filter((e): e is [string, string] => typeof e[1] === "string" && !!e[1].trim());
  if (!answers.length || answers.some(([, a]) => /no response after \d|continued (without an answer|with the answers selected)/i.test(a))) return undefined;
  return answers.map(([q, a]) => `${q} ${a}`).join("\n");
}

/** `gh issue create` or `gh pr create` as a command of its own, not as text inside another one. */
const GH_CREATES = /(?:^|[\n;&|(])\s*(?:\w+=\S*\s+)*gh\s+(issue|pr)\s+create\b/;
const MCP_CREATES = /^mcp__.*create_?(task|issue|ticket|pull_?request)$/i;
const MADE_URL = /https:\/\/(?:[\w.-]+\/[\w.-]+\/[\w.-]+\/(?:issues|pull)\/\d+|app\.clickup\.com\/t\/[\w/-]+|linear\.app\/[\w-]+\/issue\/[\w-]+|[\w-]+\.atlassian\.net\/browse\/[\w-]+)/;

/** The tickets and pull requests the session created. The daemon knows which of them the card has already. */
function madeLinks(transcript: unknown): { url: string; at: number }[] {
  if (typeof transcript !== "string") return [];
  try {
    return toolCalls(transcript).flatMap((c) => {
      const gh = c.name === "Bash" && typeof c.input.command === "string" ? GH_CREATES.exec(c.input.command)?.[1] : undefined;
      if (c.failed || !(gh || MCP_CREATES.test(c.name))) return [];
      const out = Array.isArray(c.out) ? c.out.map((b: { text?: unknown }) => b?.text ?? "").join("\n") : String(c.out ?? "");
      // gh prints the address alone on a line; other lines may name other pull requests.
      const url = gh ? new RegExp(`^https://\\S+/${gh === "pr" ? "pull" : "issues"}/\\d+$`, "m").exec(out)?.[0] : MADE_URL.exec(out)?.[0];
      return url ? [{ url, at: c.start }] : [];
    });
  } catch { /* harmless: without a transcript no link is found in it */ return []; }
}

/** Returns text for the session's context, "" when there is none. */
const broke = (error: unknown): void => reportPart("planner", "a hook of a session with a task failed", error);

export async function plannerHook(
  sub: string, payload: unknown, env: NodeJS.ProcessEnv, call: (req: unknown) => Promise<unknown>, on: (project: string) => boolean = commanderOn,
  root: string = stateRoot(),
): Promise<string> {
  const p = (payload ?? {}) as { prompt?: unknown; source?: unknown; reason?: unknown; agent_id?: unknown; tool_name?: unknown; tool_input?: { prompt?: unknown }; tool_response?: unknown; transcript_path?: unknown; background_tasks?: unknown; session_crons?: unknown };
  // A prompt the session schedules for itself comes back later looking like a typed one.
  const schedules = sub === "pre-tool-use" && SCHEDULERS.has(String(p.tool_name)) && typeof p.tool_input?.prompt === "string" && !!p.tool_input.prompt.trim();
  const answer = sub === "dialog-answered" && p.tool_name === "AskUserQuestion" ? dialogWords(p.tool_response) : undefined;
  if (sub !== "prompt-submit" && sub !== "session-start" && sub !== "stop" && sub !== "session-end" && !schedules && !answer) return "";
  if (p.agent_id !== undefined && !schedules) return "";
  try {
    const mine = held(env);
    if (mine && on(mine.project)) {
      /** Kept on disk first, so that a daemon that is down or slow gets it later; then the daemon is told to look. */
      const report = async (e: Partial<PlannerHookEntry>) => {
        keepHookEntry(root, { ...mine, at: Date.now(), ...e } as PlannerHookEntry);
        // Words that just reached the session may need an answer from the record (#1318); an older daemon has none.
        const words = e.kind === "prompted" || e.kind === "answered";
        const says = await withBudget(() => call({ kind: "planner-inbox", ...(words ? mine : {}) }), BUDGET_MS, broke);
        return words && typeof says === "string" ? says : "";
      };
      if (schedules) return await report({ kind: "scheduled", text: p.tool_input!.prompt as string });
      if (answer) return await report({ kind: "answered", text: answer });
      if (sub === "session-end") return await report({ kind: "ended", text: typeof p.reason === "string" ? p.reason : "" });
      if (sub === "prompt-submit") return await report({ kind: "prompted", text: typeof p.prompt === "string" ? p.prompt : "" });
      if (sub === "stop") {
        const links = madeLinks(p.transcript_path);
        if (links.length) await report({ kind: "made", links });
        // A session that only holds a card is not asked about a turn it ended: idle means that the operator has not typed.
        if (mine.task && env.SQUADRANT_PLANNER_ROLE !== "captain" && env.SQUADRANT_PLANNER_ROLE !== "crew") return "";
        const running = (x: unknown) => Array.isArray(x) && x.length > 0;
        return await report({ kind: "stopped", waits: running(p.background_tasks) || running(p.session_crons) });
      }
      if (!REMIND_AFTER.has(String(p.source))) return "";
      const text = await withBudget(() => call({ kind: "planner-remind", ...mine }), BUDGET_MS, broke);
      return typeof text === "string" ? text : "";
    }
    if (sub === "session-start" && p.source === "compact" && env.SQUADRANT_COMMANDER === "1") return "Your context was compacted. You keep nothing in it: call planner_status before you answer anything about the project.";
  } catch (error) { broke(error); /* a hook never holds a session up */ }
  return "";
}
