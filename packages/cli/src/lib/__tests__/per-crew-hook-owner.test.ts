import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installClaudeHooks, globalClaudeHooksInstalled } from "@squadrant/workspaces";
import { isHookInvocation } from "@squadrant/core";
import { writePerCrewSettingsLocal } from "../per-crew-settings.js";

// One owner per lifecycle event: the global set. The per-crew set carries only what the global one lacks.
describe("crew hook ownership", () => {
  let tmp: string;
  let settings: string;
  const commands = () => {
    const json = JSON.parse(fs.readFileSync(path.join(tmp, ".claude", "settings.local.json"), "utf-8"));
    return Object.values(json.hooks as Record<string, Array<{ hooks: Array<{ command: string }> }>>)
      .flatMap((entries) => entries.flatMap((e) => e.hooks.map((h) => h.command))).sort();
  };
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sq-owner-"));
    settings = path.join(tmp, "global-settings.json");
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("detects a complete global install, and only that", () => {
    expect(globalClaudeHooksInstalled(settings)).toBe(false);
    installClaudeHooks({ settingsPath: settings, cliCmd: "'/n/node' '/x/.worktrees/some-branch/dist/index.js'" });
    expect(globalClaudeHooksInstalled(settings)).toBe(true);
    const json = JSON.parse(fs.readFileSync(settings, "utf-8"));
    fs.writeFileSync(settings, JSON.stringify({ ...json, disableAllHooks: true }));
    expect(globalClaudeHooksInstalled(settings)).toBe(false);
    delete json.hooks.Stop;
    fs.writeFileSync(settings, JSON.stringify(json));
    expect(globalClaudeHooksInstalled(settings)).toBe(false);
    fs.writeFileSync(settings, "{ broken");
    expect(globalClaudeHooksInstalled(settings)).toBe(false);
  });

  /** Install the global set, drop one command from one event, and return what is left of that event. */
  const installWithout = (event: string, command: string) => {
    installClaudeHooks({ settingsPath: settings });
    const json = JSON.parse(fs.readFileSync(settings, "utf-8"));
    json.hooks[event] = json.hooks[event].filter((e: { hooks: Array<{ command: string }> }) => e.hooks[0].command !== command);
    fs.writeFileSync(settings, JSON.stringify(json));
    return JSON.stringify(json.hooks[event]);
  };

  it("does not take the workspace Stop entry for the lifecycle Stop hook", () => {
    expect(installWithout("Stop", "squadrant hooks claude stop")).toContain("workspace-turn-end");
    expect(globalClaudeHooksInstalled(settings)).toBe(false);
  });

  it("counts a global set that lacks only PermissionRequest as not installed", () => {
    expect(installWithout("PermissionRequest", "squadrant gate claude permission-request")).toBe("[]");
    expect(globalClaudeHooksInstalled(settings)).toBe(false);
  });

  it.each([true, false])("neither removes nor doubles workspace hooks in settings.local.json (global set: %s)", (globalHooks) => {
    installClaudeHooks({ settingsPath: settings });
    const { hooks } = JSON.parse(fs.readFileSync(settings, "utf-8"));
    const workspace = (Object.entries(hooks) as Array<[string, Array<{ hooks: Array<{ command: string }> }>]>)
      .map(([event, entries]) => [event, entries.filter((e) => e.hooks[0].command.includes(" claude workspace-"))] as const)
      .filter(([, entries]) => entries.length);
    const file = path.join(tmp, ".claude", "settings.local.json");
    writePerCrewSettingsLocal({ projectCwd: tmp }); // an earlier spawn's full set
    const local = JSON.parse(fs.readFileSync(file, "utf-8"));
    for (const [event, entries] of workspace) (local.hooks[event] ??= []).push(...entries);
    fs.writeFileSync(file, JSON.stringify(local));
    writePerCrewSettingsLocal({ projectCwd: tmp, globalHooks });
    writePerCrewSettingsLocal({ projectCwd: tmp, globalHooks });
    expect(commands().filter((c) => c.includes("workspace-"))).toEqual([
      "squadrant hooks claude workspace-record",
      "squadrant hooks claude workspace-session-start",
      "squadrant hooks claude workspace-turn-end",
    ]);
  });

  it("treats every installed command, the workspace ones included, as a hook invocation", () => {
    installClaudeHooks({ settingsPath: settings });
    const { hooks } = JSON.parse(fs.readFileSync(settings, "utf-8"));
    const all = (Object.values(hooks) as Array<Array<{ hooks: Array<{ command: string }> }>>)
      .flatMap((entries) => entries.flatMap((e) => e.hooks.map((h) => h.command)));
    expect(all.filter((c) => c.includes("workspace-"))).toHaveLength(3);
    for (const command of all) expect(isHookInvocation(["node", ...command.split("; ").pop()!.split(" ")]), command).toBe(true);
  });

  it("installs only PostToolUse and SubagentStop when the global set is in place", () => {
    writePerCrewSettingsLocal({ projectCwd: tmp, globalHooks: true });
    expect(commands()).toEqual(["squadrant crew _hook PostToolUse", "squadrant crew _hook SubagentStop"]);
  });

  it("drops the duplicates an earlier spawn left behind, keeping the user's own hooks", () => {
    writePerCrewSettingsLocal({ projectCwd: tmp });
    const file = path.join(tmp, ".claude", "settings.local.json");
    const json = JSON.parse(fs.readFileSync(file, "utf-8"));
    json.hooks.Stop.push({ matcher: "", hooks: [{ type: "command", command: "my-own-hook" }] });
    fs.writeFileSync(file, JSON.stringify(json));
    writePerCrewSettingsLocal({ projectCwd: tmp, globalHooks: true });
    expect(commands()).toEqual(["my-own-hook", "squadrant crew _hook PostToolUse", "squadrant crew _hook SubagentStop"]);
  });

  it("keeps the full per-crew set when the global install is missing", () => {
    writePerCrewSettingsLocal({ projectCwd: tmp, globalHooks: false });
    expect(commands()).toContain("squadrant crew _hook Stop");
    expect(commands()).toContain("squadrant crew _hook UserPromptSubmit");
  });
});
