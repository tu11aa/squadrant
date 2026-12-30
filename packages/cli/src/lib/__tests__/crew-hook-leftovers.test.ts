import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { removeCrewHookLeftovers } from "../crew-hook-leftovers.js";
import { hookCliCmd, crewHookCmd } from "../hook-command.js";

const hook = (command: string) => ({ matcher: "", hooks: [{ type: "command", command }] });
const NEW = "'/n/node' '/x/squadrant/dist/hook.js' '/x/squadrant/dist/index.js' crew _hook";

describe("removeCrewHookLeftovers", () => {
  let dir: string;
  let file: string;
  const settings = {
    permissions: { allow: ["Bash(ls:*)"] },
    hooks: {
      Stop: [hook("squadrant crew _hook Stop"), hook("say done")],
      PostToolUse: [hook(`${NEW} PostToolUse`)],
      SubagentStop: [hook("cockpit crew _hook SubagentStop")],
      PreToolUse: [hook("my-tool crew _hook PreToolUse")],
    },
  };
  const run = (tasks: { state: "working" | "done"; cwd: string }[] = []) => {
    const lines: string[] = [];
    removeCrewHookLeftovers({ projects: { shop: { path: dir } }, tasks, log: (l) => lines.push(l) });
    return lines;
  };
  const read = () => JSON.parse(fs.readFileSync(file, "utf-8"));

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "sq-left-"));
    file = path.join(dir, ".claude", "settings.local.json");
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, JSON.stringify(settings));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

  it("takes the crew hooks out and leaves everything else", () => {
    expect(run([{ state: "done", cwd: dir }])).toHaveLength(1);
    expect(read()).toEqual({
      permissions: settings.permissions,
      hooks: { Stop: [hook("say done")], PreToolUse: settings.hooks.PreToolUse },
    });
    expect(run()).toEqual([]);
  });

  it("leaves a checkout with an open --shared crew", () => {
    expect(run([{ state: "working", cwd: dir }])).toEqual([]);
    expect(read()).toEqual(settings);
  });

  it("leaves a file that cannot be parsed", () => {
    fs.writeFileSync(file, "{nope");
    expect(run()).toEqual([]);
    expect(fs.readFileSync(file, "utf-8")).toBe("{nope");
  });
});

describe("hook commands", () => {
  it("name hook.js before the CLI when the build has it", () => {
    const dist = fs.mkdtempSync(path.join(os.tmpdir(), "sq-dist-"));
    expect(hookCliCmd(dist, "/n/node")).toBe(`'/n/node' '${dist}/index.js'`);
    expect(crewHookCmd(dist)).toBeUndefined();
    fs.writeFileSync(path.join(dist, "hook.js"), "");
    expect(hookCliCmd(dist, "/n/node")).toBe(`'/n/node' '${dist}/hook.js' '${dist}/index.js'`);
    expect(crewHookCmd(dist)).toContain("index.js' crew _hook");
    fs.rmSync(dist, { recursive: true, force: true });
  });
});
