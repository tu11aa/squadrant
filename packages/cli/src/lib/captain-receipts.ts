// packages/cli/src/lib/captain-receipts.ts
//
// #1177: a captain session is a generation; its hooks drive the busy mark and the acks (`recordCaptainHook`).
// Shared by `squadrant hooks claude <sub>` and the PermissionRequest gate (#1218: a permission dialog that stays up
// is an open prompt), which owns that event; kept out of hooks.ts because hooks.ts imports gate.ts.
import { recordCaptainHook, resolveCurrentProject, type CaptainHook } from "@squadrant/core";
import { reportFault, loadConfig, stateRoot } from "@squadrant/shared";
import { thisHookIsChildClaude } from "./captain-own-session.js";
import { reportSessionActivity } from "./session-activity-report.js";

export const CAPTAIN_RECEIPT_SUBS: ReadonlySet<string> = new Set<CaptainHook>(["session-start", "prompt-submit", "pre-tool-use", "notification", "stop", "stop-failure"]);

/** Best-effort, never throws. Only the captain's own session (`SQUADRANT_ROLE=captain`) records anything. */
export async function recordCaptainReceipts(sub: CaptainHook, payload: unknown): Promise<void> {
  try {
    if (process.env.SQUADRANT_ROLE !== "captain") return;
    // #1199: a child `claude` of the captain inherits its env; only the captain's own process may move the generation.
    if (thisHookIsChildClaude()) return;
    const config = loadConfig();
    const project = resolveCurrentProject(config);
    if (!project || !config.projects[project]) return;
    await recordCaptainHook({ stateRoot: stateRoot(), project, sub, payload });
  } catch (error) {
    // Best-effort, never in the way of the session.
    reportFault({ area: "hooks", what: "a captain's receipts were lost", error, first: true });
  }
}

/** The gate's `reportWaiting`: the permission dialog stays up — report the session waiting and, for a captain, open its prompt mark. */
export async function reportPermissionWaiting(payload: unknown): Promise<void> {
  await reportSessionActivity("permission-request", payload);
  await recordCaptainReceipts("permission-request", payload);
}
