// src/control/headless/claude.ts
import { isAway } from "@squadrant/core";
import { reportFault } from "@squadrant/shared";
import type { HeadlessAdapter } from "./types.js";
import { HEADLESS_ERROR_TAIL } from "./types.js";

export const claudeHeadless: HeadlessAdapter = {
  provider: "claude",
  buildCommand(task, sessionId, o) {
    const argv = ["claude", "-p", "--output-format", "json"];
    if (sessionId) argv.push("--resume", sessionId);
    if (o?.model) argv.push("--model", o.model);
    // The file tools that read, and nothing else; no hooks and no MCP server of the machine. `=` keeps a list from
    // taking the prompt as one of its own.
    if (o?.readOnly) argv.push("--tools=Read,Grep,Glob", "--strict-mcp-config", "--settings", '{"disableAllHooks":true}', "--no-session-persistence");
    argv.push(task);
    return argv;
  },
  parseResult(stdout, exitCode) {
    if (exitCode !== 0) {
      return { outcome: "failed", exitCode, error: stdout.slice(-HEADLESS_ERROR_TAIL) };
    }
    try {
      const j = JSON.parse(stdout);
      if (j.is_error) return { outcome: "failed", error: String(j.result ?? "is_error"), sessionId: j.session_id };
      const payload = typeof j.result === "string" ? j.result : j.result == null ? "" : JSON.stringify(j.result);
      return { outcome: "done", sessionId: j.session_id, payload };
    } catch (error) {
      // The model API away is said in plain words too. The answer itself stays out of the report.
      if (!isAway(stdout)) reportFault({ area: "agents", what: "claude gave an answer that cannot be parsed", error, first: false });
      return { outcome: "done", parseWarning: true, payload: stdout };
    }
  },
};
