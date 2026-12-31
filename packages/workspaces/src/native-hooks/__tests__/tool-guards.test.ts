import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installClaudeHooks } from "../native-hook-source.js";

// t104: which hook starts a process for a tool call, run by /bin/sh as Claude does. `echo` stands for the CLI.
describe("the hooks of a tool call", () => {
  let root: string;
  let marks: string;
  let hooks: Record<string, { matcher: string; hooks: { command: string }[] }[]>;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "sq guards it's-"));
    marks = path.join(root, "tools");
    fs.mkdirSync(path.join(marks, "task:shop"), { recursive: true });
    const file = path.join(root, "settings.json");
    installClaudeHooks({ settingsPath: file, cliCmd: "echo ran", toolMarks: marks });
    hooks = JSON.parse(fs.readFileSync(file, "utf-8")).hooks;
  });
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

  /** The subs that start a process for one event of a tool, in a session with this environment. */
  const run = (event: string, tool: string, env: Record<string, string>) =>
    hooks[event].filter((m) => !m.matcher || new RegExp(/^\w+$/.test(m.matcher) ? `^${m.matcher}$` : m.matcher).test(tool))
      .flatMap((m) => m.hooks.map((h) => spawnSync("/bin/sh", ["-c", h.command], { env: { PATH: process.env.PATH!, ...env }, encoding: "utf-8" })))
      .flatMap((r) => { expect(r.status).toBe(0); return r.stdout ? [r.stdout.trim().split(" ").pop()] : []; });

  const CREW = { SQUADRANT_CREW_TASK_ID: "t-1", SQUADRANT_CREW_PROJECT: "shop" };
  const CAPTAIN = { SQUADRANT_ROLE: "captain", SQUADRANT_PANE_KEY: "captain:shop" };
  const TASK = { SQUADRANT_SIDE_SESSION: "1", SQUADRANT_PANE_KEY: "task:shop/t104" };
  const mark = (name: string) => fs.writeFileSync(path.join(marks, name), "");

  it.each([["crew", CREW, "t-1"], ["captain", CAPTAIN, "captain:shop"]])("a %s whose module reports its tools starts nothing for a Read", (_n, env, name) => {
    expect(run("PreToolUse", "Read", env)).toEqual(["tool-start"]);
    expect(run("PostToolUse", "Read", env)).toEqual(["post-tool-use"]);
    expect(run("PostToolUseFailure", "Read", env)).toEqual(["tool-failed"]);
    mark(name);
    for (const event of ["PreToolUse", "PostToolUse", "PostToolUseFailure"]) expect(run(event, "Read", env)).toEqual([]);
    fs.rmSync(path.join(marks, name));
    expect(run("PreToolUse", "Read", env)).toEqual(["tool-start"]);
  });

  it("the captain of a task has the rules of a Read from its module", () => {
    expect(run("PostToolUse", "Read", TASK)).toEqual(["post-tool-use"]);
    mark("task:shop/t104");
    expect(run("PostToolUse", "Read", TASK)).toEqual([]);
  });

  it("a session of nobody keeps the rules hook, and a mark of another session does not count", () => {
    mark("t-1");
    expect(run("PreToolUse", "Read", {})).toEqual([]);
    expect(run("PostToolUse", "Read", {})).toEqual(["post-tool-use"]);
    expect(run("PostToolUse", "Read", CAPTAIN)).toEqual(["post-tool-use"]);
  });

  it.each(["Bash", "Write", "Edit", "MultiEdit", "NotebookEdit", "CronCreate", "ScheduleWakeup", "mcp__squadrant__crew_signal_done", "AskUserQuestion"])(
    "the checks run for %s with and without the mark, once", (tool) => {
      const checks = () => run("PreToolUse", tool, CREW).filter((s) => s !== "ask-question");
      expect(checks()).toEqual(["pre-tool-use"]);
      mark("t-1");
      expect(checks()).toEqual(["pre-tool-use"]);
    });

  it("a background session, which has the environment of another one and no module, keeps its hooks", () => {
    mark("t-1");
    expect(run("PostToolUse", "Read", { ...CREW, CLAUDE_CODE_SESSION_KIND: "bg" })).toEqual(["post-tool-use"]);
  });

  it("what the module does not hear keeps its hook", () => {
    mark("t-1");
    expect(run("PostToolUseFailure", "WebSearch", CREW)).toEqual(["post-tool-failure"]);
    expect(run("PostToolUseFailure", "mcp__x__y", CREW)).toEqual(["post-tool-failure"]);
  });
});
