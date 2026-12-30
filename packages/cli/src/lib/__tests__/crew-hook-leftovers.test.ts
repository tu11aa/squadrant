import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_CONFIG_PATH } from "@squadrant/shared";
import { removeCrewHookLeftovers, removeCrewHookLeftoversAtStart } from "../crew-hook-leftovers.js";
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
  const run = (tasks: { state: "working" | "done" | "cancelled"; cwd: string; provider: "claude" | "codex" }[] = []) => {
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
    expect(run([{ state: "cancelled", cwd: dir, provider: "claude" }, { state: "working", cwd: dir, provider: "codex" }])).toHaveLength(1);
    expect(read()).toEqual({
      permissions: settings.permissions,
      hooks: { Stop: [hook("say done")], PreToolUse: settings.hooks.PreToolUse },
    });
    expect(run()).toEqual([]);
  });

  // A finished crew keeps its tab, and `crew send` continues it without writing its hooks again.
  it.each(["working", "done"] as const)("leaves a checkout with a %s --shared claude crew", (state) => {
    expect(run([{ state, cwd: dir, provider: "claude" }])).toEqual([]);
    expect(read()).toEqual(settings);
  });

  it("at the daemon's start: cleans the registered checkouts, except under an isolated config", () => {
    fs.mkdirSync(path.dirname(DEFAULT_CONFIG_PATH), { recursive: true });
    fs.writeFileSync(DEFAULT_CONFIG_PATH, JSON.stringify({ projects: { shop: { path: dir } } }));
    process.env.SQUADRANT_CONFIG = path.join(dir, "config.json");
    try {
      removeCrewHookLeftoversAtStart(() => [], () => {});
      expect(read()).toEqual(settings);
    } finally {
      delete process.env.SQUADRANT_CONFIG;
    }
    removeCrewHookLeftoversAtStart(() => [], () => {});
    expect(read().hooks.PostToolUse).toBeUndefined();
    fs.rmSync(DEFAULT_CONFIG_PATH);
  });

  it("is what the daemon calls at its start", () => {
    const daemon = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "../../squadrantd.ts"), "utf-8");
    expect(daemon).toContain("removeCrewHookLeftoversAtStart(() => store.listAll(), log);");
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
    expect(crewHookCmd(dist, "/n/node")).toBeUndefined();
    fs.writeFileSync(path.join(dist, "hook.js"), "");
    expect(hookCliCmd(dist, "/n/node")).toBe(`H='${dist}/hook.js'; [ -e "$H" ] || H=; '/n/node' \${H:+"$H"} '${dist}/index.js'`);
    expect(crewHookCmd(dist, "/n/node")!("Stop")).toBe(
      `[ -e '${dist}/hook.js' ] && exec '/n/node' '${dist}/hook.js' '${dist}/index.js' crew _hook Stop; squadrant crew _hook Stop`);
    fs.rmSync(dist, { recursive: true, force: true });
  });
});
