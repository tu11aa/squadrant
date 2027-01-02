// The bridge from a claude crew's own hooks to the daemon (`squadrant crew _hook <event>`). Env-gated on
// SQUADRANT_CREW_TASK_ID/PROJECT, and anti-#2576: a hook never ends a task, terminal state is `crew signal`.
import { mapClaudeHookToEvent } from "@squadrant/agents";
import { reportFault } from "@squadrant/shared";
import { speaksForParent } from "./captain-own-session.js";
import { reportLostSignal } from "./cli-failure.js";
import { squadrantdCall } from "./squadrantd-call.js";

const EVERY_TOOL = new Set(["PreToolUse", "PostToolUse", "PostToolUseFailure"]);

/** Always exits 0: a non-zero exit would block the conversation. */
export async function runCrewHook(event: string): Promise<void> {
  const taskId = process.env.SQUADRANT_CREW_TASK_ID;
  const project = process.env.SQUADRANT_CREW_PROJECT;
  if (!taskId || !project) { process.exit(0); }
  // Drain stdin (Claude posts hook JSON there). Tolerate missing/malformed.
  let stdin = "";
  try {
    for await (const chunk of process.stdin) stdin += chunk;
  } catch { /* harmless: the input was closed, and what came before is read */ }
  // #782: the PermissionRequest event is owned by the global permission gate
  // (`squadrant gate claude permission-request` → commands/gate.ts), which is
  // reconciled into ~/.claude/settings.json on every daemon boot. Emitting a
  // second decision / task.blocked here would race an auto-approval. No-op.
  if (event === "PermissionRequest") { process.exit(0); }
  // #1145: a `claude` the crew started itself is not the crew.
  if (speaksForParent(EVERY_TOOL.has(event))) { process.exit(0); }
  let payload: unknown = undefined;
  if (stdin.trim()) {
    try { payload = JSON.parse(stdin); } catch (error) { reportFault({ area: "hooks", what: "Claude gave a hook an input that cannot be read", error, first: false }); }
  }
  const ev = mapClaudeHookToEvent(event, payload, taskId);
  if (!ev) { process.exit(0); }
  try {
    await squadrantdCall({ kind: "event", project, event: ev });
  } catch (error) {
    if (ev.type !== "task.progress") reportLostSignal({ area: "hooks", what: `a crew's signal was lost: ${ev.type}`, error, project, task: taskId, first: true });
    // Daemon down: do NOT block Claude. Hook contract requires exit 0;
    // a non-zero exit would block the conversation.
  }
  process.exit(0);
}
