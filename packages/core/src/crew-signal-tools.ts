// Tool definitions + handler for the `squadrant mcp` crew-signal tools (#1029). Agent-agnostic and SDK-free:
// the CLI registers these with the MCP SDK; tests drive `callCrewSignalTool` against a fake daemon `call`.
import { performCrewSignal, type CrewSignalState } from "./crew-signal.js";

export interface CrewSignalTool {
  name: string;
  state: CrewSignalState;
  description: string;
  /** Field name -> description. All fields are optional strings; task id/project default to the crew env. */
  fields: Record<string, string>;
}

const IDS = {
  task_id: "Explicit task id. Omit under a crew spawn: it is read from SQUADRANT_CREW_TASK_ID.",
  project: "Explicit project. Omit under a crew spawn: it is read from SQUADRANT_CREW_PROJECT.",
  idempotency_key: "Optional. A retry of the same signal with the same key is applied once.",
};

/** In a project with task records, done and review are refused until these are there; the refusal names what is missing. */
const CLAIM = {
  live_check: "The folder of the live check you ran on the changed product, the one that holds its runs (by hand: squadrant live-check run <folder> first, then review.json in the folder it prints). It must have a review.html (squadrant live-check page <folder>; format: squadrant live-check page --help); an .html file is taken too.",
  no_live_check: "Instead of live_check: the reason why there was none. The operator sees it.",
  live_result: "Only when your task is the live check of a whole goal: what it found about the \"done when\" lines of its cards, one of \"holds\", \"partly\", \"does not hold\".",
  pr_text: "File with the pull request's title (first line) and body, when there is no pull request yet.",
  left_work: "Only when the refusal asks for it: whose the work is that lies in the project's own checkout, or why it stays there. The operator sees it.",
};

export const CREW_SIGNAL_TOOLS: CrewSignalTool[] = [
  {
    name: "crew_signal_done",
    state: "done",
    description:
      "Main session only — Agent-tool subagents must not call this; return your result to the parent. Declare this crew task done, after your own settle-check (work committed, git status clean). Same as `squadrant crew signal done`. Errors if the task is already terminal.",
    fields: { message: "One-line summary for the captain. Append `Rules: <id>, <id>` if you applied knowledge-base rules.", ...CLAIM, ...IDS },
  },
  {
    name: "crew_signal_blocked",
    state: "blocked",
    description: "Main session only — subagents return their result to the parent instead. Tell the captain you are blocked and need a decision, then wait. Same as `squadrant crew signal blocked`.",
    fields: { question: "The question for the captain.", ...IDS },
  },
  {
    name: "crew_signal_failed",
    state: "failed",
    description: "Main session only — subagents return their result to the parent instead. Declare this crew task failed after an unrecoverable error. Same as `squadrant crew signal failed`.",
    fields: { error: "Why it failed.", ...IDS },
  },
  {
    name: "crew_signal_review",
    state: "review",
    description:
      "Main session only — subagents return their result to the parent instead. Checkpoint for captain review: work is committed on the crew branch and awaits a diff review before push + PR. Not terminal. Same as `squadrant crew signal review`.",
    fields: { message: "Review summary.", ...CLAIM, ...IDS },
  },
];

export interface CrewSignalToolResult {
  text: string;
  isError: boolean;
}

export async function callCrewSignalTool(
  name: string,
  args: Record<string, unknown>,
  deps: { call: (req: unknown, opts?: { timeoutMs?: number }) => Promise<unknown> },
): Promise<CrewSignalToolResult> {
  const tool = CREW_SIGNAL_TOOLS.find((t) => t.name === name);
  if (!tool) return { text: `unknown tool '${name}'`, isError: true };
  const str = (k: string): string | undefined => (typeof args[k] === "string" && args[k] !== "" ? (args[k] as string) : undefined);
  const o = {
    ...(str("message") !== undefined ? { message: str("message")! } : {}),
    ...(str("question") !== undefined ? { question: str("question")! } : {}),
    ...(str("error") !== undefined ? { error: str("error")! } : {}),
    ...(str("live_check") !== undefined ? { liveCheck: str("live_check")! } : {}),
    ...(str("no_live_check") !== undefined ? { noLiveCheck: str("no_live_check")! } : {}),
    ...(str("live_result") !== undefined ? { liveResult: str("live_result")! } : {}),
    ...(str("pr_text") !== undefined ? { prText: str("pr_text")! } : {}),
    ...(str("left_work") !== undefined ? { leftWork: str("left_work")! } : {}),
    ...(str("task_id") !== undefined ? { taskId: str("task_id")! } : {}),
    ...(str("project") !== undefined ? { project: str("project")! } : {}),
    ...(str("idempotency_key") !== undefined ? { idempotencyKey: str("idempotency_key")! } : {}),
  };
  try {
    return { text: await performCrewSignal(tool.state, o, deps), isError: false };
  } catch (e) {
    return { text: (e as Error).message, isError: true };
  }
}

/**
 * The MCP `tools/list` payload. Under a crew (SQUADRANT_CREW_TASK_ID set) each tool carries
 * `_meta: { "anthropic/alwaysLoad": true }` so Claude Code (>= 2.1.285) loads it upfront instead of deferring it
 * behind ToolSearch; other MCP clients ignore `_meta`. A non-crew session (captain, operator) keeps them
 * deferred. A server-level `alwaysLoad` in the registration overrides this either way.
 */
export function crewSignalToolList(env: NodeJS.ProcessEnv = process.env) {
  const crew = !!env.SQUADRANT_CREW_TASK_ID;
  return CREW_SIGNAL_TOOLS.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: {
      type: "object" as const,
      properties: Object.fromEntries(Object.entries(t.fields).map(([k, description]) => [k, { type: "string", description }])),
    },
    ...(crew ? { _meta: { "anthropic/alwaysLoad": true } } : {}),
  }));
}
