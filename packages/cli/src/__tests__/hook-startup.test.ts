import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// Hooks run on every tool call of every session: they must not sync files or write config (needs `pnpm build`).
const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../dist/index.js");

describe("hook invocations skip the startup sync", () => {
  let home: string;
  beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), "sq-home-")); });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
  const run = (...args: string[]) =>
    spawnSync(process.execPath, [bin, ...args], { input: "{}", env: { PATH: process.env.PATH, HOME: home, SQUADRANT_DAEMON_SKIP: "1" }, encoding: "utf-8" });
  const synced = () => fs.existsSync(path.join(home, ".config", "squadrant", "plugin"));

  it.each([
    [["hooks", "claude", "pre-tool-use"]],
    [["hooks", "claude", "workspace-session-start"]],
    [["hooks", "claude", "workspace-record"]],
    [["hooks", "claude", "workspace-turn-end"]],
    [["gate", "claude", "permission-request"]],
    [["crew", "_hook", "PostToolUse"]],
  ])("%j writes no runtime copy", (args) => {
    expect(run(...args).status).toBe(0);
    expect(synced()).toBe(false);
  });

  it("an ordinary command still syncs", () => {
    run("sessions");
    expect(synced()).toBe(true);
  });
});
