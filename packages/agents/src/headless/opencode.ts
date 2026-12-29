// src/control/headless/opencode.ts
import { isAway } from "@squadrant/core";
import { reportFault } from "@squadrant/shared";
import type { HeadlessAdapter } from "./types.js";
import { HEADLESS_ERROR_TAIL } from "./types.js";

// opencode `run` is used for one-shot; serve-session wiring is a later spec.
// Process-exit is the done-signal here (foundational scope).
export const opencodeHeadless: HeadlessAdapter = {
  provider: "opencode",
  buildCommand(task, sessionId, o) {
    const argv = ["opencode", "run", "--format", "json"];
    if (sessionId) argv.push("--session", sessionId);
    if (o?.model) argv.push("--model", o.model);
    // Its built-in "plan" agent edits nothing.
    if (o?.readOnly) argv.push("--agent", "plan");
    argv.push(task);
    return argv;
  },
  parseResult(stdout, exitCode) {
    if (exitCode !== 0) return { outcome: "failed", exitCode, error: stdout.slice(-HEADLESS_ERROR_TAIL) };
    try {
      const j = JSON.parse(stdout);
      const payload = typeof j.result === "string" ? j.result : JSON.stringify(j.result ?? stdout);
      return { outcome: "done", sessionId: j.sessionID ?? j.session_id, payload };
    } catch (error) {
      // The model API away is said in plain words too. The answer itself stays out of the report.
      if (!isAway(stdout)) reportFault({ area: "agents", what: "opencode gave an answer that cannot be parsed", error, first: false });
      return { outcome: "done", parseWarning: true, payload: stdout };
    }
  },
};
