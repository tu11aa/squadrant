import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildActivityHookSignal, captainProjectForHook } from "../../lib/session-activity-report.js";

const CAPTAIN_ENV = { SQUADRANT_ROLE: "captain" } as NodeJS.ProcessEnv;
const CREW_ENV = { SQUADRANT_CREW_TASK_ID: "t1", SQUADRANT_CREW_PROJECT: "p" } as NodeJS.ProcessEnv;
const payload = (o: Record<string, unknown> = {}) => ({ session_id: "S1", ...o });

describe("buildActivityHookSignal — hook hygiene (#1178)", () => {
  it("reports a captain's SessionStart with its source, keyed by the injected pane key", () => {
    const sig = buildActivityHookSignal("session-start", payload({ source: "clear" }), { ...CAPTAIN_ENV, SQUADRANT_PANE_KEY: "captain:p" }, "p", 5);
    expect(sig).toMatchObject({ paneKey: "captain:p", role: "captain", project: "p", event: "SessionStart", source: "clear", sessionId: "S1", at: 5 });
  });

  it("falls back to captain:<project> when the pane key was not injected (captain launched before the upgrade)", () => {
    expect(buildActivityHookSignal("stop", payload(), CAPTAIN_ENV, "p", 5)?.paneKey).toBe("captain:p");
  });

  it("reports a crew against crew:<taskId>", () => {
    expect(buildActivityHookSignal("prompt-submit", payload(), CREW_ENV, null, 5)).toMatchObject({ paneKey: "crew:t1", role: "crew", project: "p", event: "UserPromptSubmit" });
  });

  it("is env-gated: a plain claude window reports nothing", () => {
    expect(buildActivityHookSignal("session-start", payload({ source: "startup" }), {} as NodeJS.ProcessEnv, "p", 5)).toBeNull();
    expect(buildActivityHookSignal("session-start", payload({ source: "startup" }), CAPTAIN_ENV, null, 5)).toBeNull(); // captain env, unresolvable project
  });

  it("drops subagent events (agent_id on the payload)", () => {
    expect(buildActivityHookSignal("stop", payload({ agent_id: "a1" }), CAPTAIN_ENV, "p", 5)).toBeNull();
  });

  it("drops other agents that run Claude's hooks (Cursor / Copilot payloads, or no session_id)", () => {
    expect(buildActivityHookSignal("stop", payload({ conversation_id: "c" }), CAPTAIN_ENV, "p", 5)).toBeNull();
    expect(buildActivityHookSignal("stop", payload({ cursor_version: "1" }), CAPTAIN_ENV, "p", 5)).toBeNull();
    expect(buildActivityHookSignal("stop", payload({ hook_event_name: "agentStop" }), CAPTAIN_ENV, "p", 5)).toBeNull();
    expect(buildActivityHookSignal("stop", {}, CAPTAIN_ENV, "p", 5)).toBeNull();
    expect(buildActivityHookSignal("stop", undefined, CAPTAIN_ENV, "p", 5)).toBeNull();
  });

  it("accepts Claude's own hook_event_name", () => {
    expect(buildActivityHookSignal("stop", payload({ hook_event_name: "Stop" }), CAPTAIN_ENV, "p", 5)).not.toBeNull();
  });

  it("ignores sub-commands that are not session-activity events", () => {
    expect(buildActivityHookSignal("pre-tool-use", payload(), CAPTAIN_ENV, "p", 5)).toBeNull();
    expect(buildActivityHookSignal("notification", payload(), CAPTAIN_ENV, "p", 5)).toBeNull();
  });

  it("carries the detail for SessionEnd, StopFailure and PermissionRequest", () => {
    expect(buildActivityHookSignal("session-end", payload({ reason: "logout" }), CAPTAIN_ENV, "p", 5)?.detail).toBe("logout");
    expect(buildActivityHookSignal("stop-failure", payload({ error: "overloaded" }), CAPTAIN_ENV, "p", 5)?.detail).toBe("overloaded");
    expect(buildActivityHookSignal("permission-request", payload({ tool_name: "Bash" }), CAPTAIN_ENV, "p", 5)?.detail).toBe("Bash");
    expect(buildActivityHookSignal("permission-request", payload({ tool_name: "Bash", tool_input: { command: `echo a\n${"b".repeat(200)}` } }), CAPTAIN_ENV, "p", 5)?.detail).toBe(`Bash(echo a ${"b".repeat(73)}…)`);
    expect(buildActivityHookSignal("permission-request", payload({ tool_name: "Write", tool_input: { file_path: "/a", content: "secret" } }), CAPTAIN_ENV, "p", 5)?.detail).toBe("Write(/a)");
  });
});

describe("captainProjectForHook — child claude (#1199)", () => {
  it("a child claude of the captain resolves no captain project, so it reports nothing and cannot rebind the captain pane", () => {
    const projects = { p: { path: "/w/p" } };
    const env = { SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:p" } as NodeJS.ProcessEnv;
    expect(captainProjectForHook(env, "/w/p", projects, false)).toBe("p");
    const project = captainProjectForHook(env, "/w/p", projects, true);
    expect(project).toBeNull();
    expect(buildActivityHookSignal("session-start", payload({ source: "startup" }), env, project, 5)).toBeNull();
  });
});

describe("captainProjectForHook — F0 symlinked project paths (#1186 review)", () => {
  let tmp: string | undefined;
  afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = undefined; });

  it("prefers the project named by the injected pane key", () => {
    expect(captainProjectForHook({ SQUADRANT_PANE_KEY: "captain:p" }, "/somewhere/else", { p: { path: "/w/p" } })).toBe("p");
  });

  it("ignores a pane key for a project not in config and falls back to the cwd", () => {
    expect(captainProjectForHook({ SQUADRANT_PANE_KEY: "captain:gone" }, "/w/p/sub", { p: { path: "/w/p" } })).toBe("p");
  });

  it("matches a cwd that is the realpath of a symlinked project path", () => {
    tmp = mkdtempSync(join(tmpdir(), "hooks-f0-"));
    mkdirSync(join(tmp, "real"));
    symlinkSync(join(tmp, "real"), join(tmp, "link"));
    expect(captainProjectForHook({}, realpathSync(join(tmp, "real")), { p: { path: join(tmp, "link") } })).toBe("p");
  });
});
