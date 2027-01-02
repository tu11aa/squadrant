import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readHookEntries } from "@squadrant/core";
import { describe, expect, it, vi } from "vitest";
import { plannerHook } from "../planner-hook.js";
import { plannerActor } from "../planner-client.js";
import { mcpRole, mcpToolList } from "../captain-mcp-tools.js";

const crew = { SQUADRANT_CREW_TASK_ID: "c1", SQUADRANT_CREW_PROJECT: "alpha" };
const captain = { SQUADRANT_PLANNER_TASK: "t1", SQUADRANT_PLANNER_ROLE: "captain", SQUADRANT_SIDE_PROJECT: "alpha", SQUADRANT_SIDE_SESSION: "1" };

describe("the planner hook", () => {
  const run = async (sub: string, payload: object, env: object, on = true) => {
    const call = vi.fn(async () => "You hold task t1");
    const config = vi.fn(() => on);
    const root = mkdtempSync(join(tmpdir(), "hook-"));
    const out = await plannerHook(sub, payload, env as NodeJS.ProcessEnv, call, config, root);
    const kept = readHookEntries(root).map(({ entry: { at: _at, ...e } }) => e);
    return { out, kept, calls: call.mock.calls.map((c) => (c as unknown[])[0]), config: config.mock.calls.length };
  };

  it("costs a session squadrant does not know nothing: no daemon call, no config read", async () => {
    for (const env of [{}, { SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:alpha" }, { SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_PROJECT: "alpha" }]) {
      for (const sub of ["prompt-submit", "session-start", "stop", "pre-tool-use"]) {
        expect(await run(sub, { prompt: "x", source: "compact" }, env)).toEqual({ out: "", kept: [], calls: [], config: 0 });
      }
    }
  });
  it("with the switch off, a crew's hook stops at the config", async () => {
    expect(await run("prompt-submit", { prompt: "x" }, crew, false)).toEqual({ out: "", kept: [], calls: [], config: 1 });
    expect(await run("pre-tool-use", {}, crew)).toEqual({ out: "", kept: [], calls: [], config: 0 });
  });
  it("reports a prompt, and reminds after a resume or a compact but not at the first start", async () => {
    expect(await run("prompt-submit", { prompt: "go" }, crew)).toMatchObject({ kept: [{ kind: "prompted", project: "alpha", crewTaskId: "c1", text: "go" }], calls: [{ kind: "planner-inbox", project: "alpha", crewTaskId: "c1" }] });
    expect((await run("prompt-submit", { prompt: "go" }, captain)).kept).toEqual([{ kind: "prompted", project: "alpha", task: "t1", text: "go" }]);
    expect(await run("session-start", { source: "compact" }, captain)).toMatchObject({ out: "You hold task t1" });
    expect(await run("session-start", { source: "startup" }, captain)).toMatchObject({ out: "", calls: [] });
    expect((await run("prompt-submit", { prompt: "x", agent_id: "a" }, captain)).kept).toEqual([]);
  });
  it("gives the session what the record answers to words that reached it, and to nothing else (#1318)", async () => {
    expect((await run("prompt-submit", { prompt: "one more thing" }, captain)).out).toBe("You hold task t1");
    expect((await run("dialog-answered", { tool_name: "AskUserQuestion", tool_response: { answers: { "Which?": "both" } } }, captain)).out).toBe("You hold task t1");
    expect(await run("stop", {}, captain)).toMatchObject({ out: "", calls: [{ kind: "planner-inbox" }] });
    const old = await plannerHook("prompt-submit", { prompt: "x" }, captain as NodeJS.ProcessEnv, async () => ({ ok: true }), () => true, mkdtempSync(join(tmpdir(), "hook-")));
    expect(old).toBe("");
  });
  it("reports a prompt the session schedules for itself, and no other tool call", async () => {
    expect((await run("pre-tool-use", { tool_name: "ScheduleWakeup", tool_input: { prompt: "check again" } }, captain)).kept).toEqual([{ kind: "scheduled", project: "alpha", task: "t1", text: "check again" }]);
    expect(await run("pre-tool-use", { tool_name: "Bash", tool_input: { command: "ls" } }, captain)).toEqual({ out: "", kept: [], calls: [], config: 0 });
    expect(await run("pre-tool-use", { tool_name: "CronCreate", tool_input: { prompt: "x" } }, {})).toEqual({ out: "", kept: [], calls: [], config: 0 });
  });
  it("reports the turn end of a captain or a crew, and whether it waits for something it started", async () => {
    expect((await run("stop", { background_tasks: [], session_crons: [] }, captain)).kept).toEqual([{ kind: "stopped", project: "alpha", task: "t1", waits: false }]);
    expect((await run("stop", { background_tasks: [{ id: "b" }] }, captain)).kept).toMatchObject([{ waits: true }]);
    expect((await run("stop", { session_crons: [{ id: "c" }] }, captain)).kept).toMatchObject([{ waits: true }]);
    expect((await run("stop", { background_tasks: [{ id: "b" }] }, crew)).kept).toEqual([{ kind: "stopped", project: "alpha", crewTaskId: "c1", waits: true }]);
    expect((await run("stop", {}, { ...captain, SQUADRANT_PLANNER_ROLE: "crew" })).kept).toMatchObject([{ kind: "stopped", task: "t1", waits: false }]);
    // The operator's own session that was only given a card: idle means that they have not typed.
    expect((await run("stop", {}, { ...captain, SQUADRANT_PLANNER_ROLE: "session" })).kept).toEqual([]);
    expect((await run("stop", { agent_id: "a" }, captain)).kept).toEqual([]);
  });
  it("reports at a turn end the tickets and pull requests the session created, and nothing it only mentioned", async () => {
    const file = join(mkdtempSync(join(tmpdir(), "made-")), "t.jsonl");
    let n = 0;
    const at = (s: number) => new Date(Date.UTC(2026, 11, 24, 9, 0, s)).toISOString();
    const ran = (name: string, input: object, out: unknown, is_error = false) => {
      const id = `c${++n}`;
      return [{ type: "assistant", timestamp: at(n), message: { content: [{ type: "tool_use", id, name, input }] } },
        { type: "user", timestamp: at(n), message: { content: [{ type: "tool_result", tool_use_id: id, content: out, is_error }] } }];
    };
    const gh = (k: string, i: number) => `https://github.com/o/r/${k}/${i}`;
    writeFileSync(file, [
      ...ran("Bash", { command: "cd /x && gh issue create --title a --body-file b.md" }, `Creating issue in o/r\n\n${gh("issues", 1)}\n`),
      ...ran("Bash", { command: "git push\ngh pr create --draft --body x" }, `remote: Create a pull request at ${gh("pull", 98)}/new\n${gh("pull", 2)}`),
      ...ran("mcp__claude_ai_ClickUP_MCP__clickup_create_task", { name: "a" }, [{ type: "text", text: '{"id":"86abc","url":"https://app.clickup.com/t/86abc"}' }]),
      ...ran("Bash", { command: "grep -rn 'gh issue create' ." }, gh("issues", 90)),
      ...ran("Bash", { command: "gh issue view 91" }, gh("issues", 91)),
      ...ran("Bash", { command: "gh issue create --title b" }, gh("issues", 92), true),
      ...ran("mcp__claude_ai_ClickUP_MCP__clickup_create_task_comment", {}, "https://app.clickup.com/t/86zzz"),
    ].map((l) => JSON.stringify(l)).join("\n"));
    const links = [[gh("issues", 1), 1], [gh("pull", 2), 2], ["https://app.clickup.com/t/86abc", 3]].map(([url, s]) => ({ url, at: Date.parse(at(s as number)) }));
    expect((await run("stop", { transcript_path: file }, crew)).kept).toEqual([{ kind: "made", project: "alpha", crewTaskId: "c1", links }, expect.objectContaining({ kind: "stopped" })]);
    expect((await run("stop", { transcript_path: file }, captain)).kept).toMatchObject([{ kind: "made", links }, { kind: "stopped" }]);
    expect((await run("stop", { transcript_path: "/not/there" }, captain)).kept).toMatchObject([{ kind: "stopped" }]);
    expect((await run("stop", { transcript_path: file }, crew, false)).kept).toEqual([]);
  });
  it("reports the end of its session", async () => {
    expect((await run("session-end", { reason: "prompt_input_exit" }, captain)).kept).toEqual([{ kind: "ended", project: "alpha", task: "t1", text: "prompt_input_exit" }]);
    expect((await run("session-end", { reason: "other" }, crew)).kept).toMatchObject([{ kind: "ended", crewTaskId: "c1" }]);
    expect((await run("session-end", {}, {})).kept).toEqual([]);
  });
  const dialog = (tool_response: object, more: object = {}) => ({ tool_name: "AskUserQuestion", tool_response, ...more });
  it("reports what a person answered in the question dialog", async () => {
    expect((await run("dialog-answered", dialog({ answers: { "Which colour?": "Red" }, annotations: {} }), captain)).kept)
      .toEqual([{ kind: "answered", project: "alpha", task: "t1", text: "Which colour? Red" }]);
    expect((await run("dialog-answered", dialog({ answers: { "Which?": "my own words" } }), crew)).kept).toMatchObject([{ kind: "answered", crewTaskId: "c1" }]);
  });
  it("takes nothing from a dialog that no person closed, or a sub-agent's, or a session without a task", async () => {
    for (const r of [
      { answers: { "Which?": "Red" }, afkTimeoutMs: 60_000 },
      { answers: {} },
      { answers: { "Which?": "No response after 60s — continued without an answer" } },
      {},
    ]) expect((await run("dialog-answered", dialog(r), captain)).kept).toEqual([]);
    expect((await run("dialog-answered", dialog({ answers: { q: "a" } }, { agent_id: "x" }), captain)).kept).toEqual([]);
    expect(await run("dialog-answered", dialog({ answers: { q: "a" } }), {})).toEqual({ out: "", kept: [], calls: [], config: 0 });
  });
  it("a daemon that is down or slow never holds the session up", async () => {
    expect(await plannerHook("prompt-submit", { prompt: "x" }, crew, async () => { throw new Error("down"); }, () => true)).toBe("");
  });
});

describe("who is asking", () => {
  it("is the operator only outside every agent session", () => {
    const role = (env: object) => plannerActor("cli", undefined, env as NodeJS.ProcessEnv).role;
    expect(role({})).toBe("operator");
    expect(role({ CLAUDECODE: "1" })).toBe("session");
    expect(role({ CLAUDE_CODE_SESSION_ID: "s" })).toBe("session");
    for (const env of [{ SQUADRANT_SIDE_SESSION: "1", SQUADRANT_SIDE_PROJECT: "alpha" }, { SQUADRANT_THREAD_ID: "x" }, { SQUADRANT_AGENT: "codex" }]) expect(role(env)).toBe("session");
    expect(role({ SQUADRANT_CONFIG: "/x", SQUADRANT_WORKSPACE_DIR: "/y" })).toBe("operator"); // a dev shell
    expect(role({ SQUADRANT_ROLE: "captain" })).toBe("session"); // a captain of a project with the switch off
    expect(role({ SQUADRANT_ROLE: "captain", SQUADRANT_COMMANDER: "1" })).toBe("commander");
    expect(role(crew)).toBe("crew");
    expect(plannerActor("mcp", undefined, captain as never)).toEqual({ role: "captain", task: "t1", via: "mcp" });
  });
});

describe("tools per role", () => {
  const names = (env: object) => mcpToolList(env as NodeJS.ProcessEnv).map((t) => t.name);
  it("a captain without the switch, a crew and a side session see what they always saw", () => {
    expect(names({ SQUADRANT_ROLE: "captain" })).toEqual(expect.arrayContaining(["crew_spawn", "thread_open"]));
    expect(names({ SQUADRANT_ROLE: "captain" }).some((n) => n.startsWith("planner"))).toBe(false);
    expect(names(crew).every((n) => n.startsWith("crew_signal"))).toBe(true);
    expect(names({ SQUADRANT_SIDE_SESSION: "1" })).toEqual([]);
  });
  it("the commander has the records and no way to run a crew itself; a task's captain has both", () => {
    const c = names({ SQUADRANT_ROLE: "captain", SQUADRANT_COMMANDER: "1" });
    expect(c).toEqual(["planner_status", "planner_task", "planner_find", "planner_events", "planner_do", "captain_open", "captain_compact", "status", "rules_search", "check_inbox", "patrol_status", "patrol_do"]);
    expect(names(captain)).toEqual(expect.arrayContaining(["planner_do", "crew_spawn", "crew_send"]));
    const spawn = mcpToolList(captain as never).find((t) => t.name === "crew_spawn")!;
    expect(Object.keys(spawn.inputSchema.properties)).toEqual(expect.arrayContaining(["step", "task_id"]));
    expect(Object.keys(mcpToolList({ SQUADRANT_ROLE: "captain" } as never).find((t) => t.name === "crew_spawn")!.inputSchema.properties)).not.toContain("step");
  });
  it("shows each role the actions it may use", () => {
    const text = (env: object) => mcpToolList(env as NodeJS.ProcessEnv).find((t) => t.name === "planner_do")!.description;
    expect(text({ SQUADRANT_ROLE: "captain", SQUADRANT_COMMANDER: "1" })).toMatch(/task\.done[\s\S]*own words/);
    expect(text(captain)).toContain("task.done"); // for its own card, after the operator said so; the daemon checks
    expect(text(captain)).not.toContain("task.revise-plan");
    expect(mcpRole({ SQUADRANT_PLANNER_TASK: "t1", SQUADRANT_PLANNER_ROLE: "crew" } as never)).toBe("task-captain");
  });
});
