import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { installClaudeHooks, globalClaudeHooksInstalled } from "@squadrant/workspaces";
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
