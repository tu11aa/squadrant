// scripts/spawn-workspace.sh must never change the operator's cmux focus.
// Before the fix it ran `new-workspace` without --focus false and then
// `select-workspace` back to the CALLER's workspace (not the one the operator
// was looking at), and `select-workspace` on an already-existing workspace.
// A stub cmux records every call; the script runs for real against it.

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const SCRIPT = path.resolve(__dirname, "../../../../../scripts/spawn-workspace.sh");

let tmp: string;
let log: string;

function runScript(existing: boolean, fresh: boolean): string[] {
  // The script hashes the role template and the skills under $HOME (pipefail: they must exist).
  const templates = path.join(tmp, ".config", "squadrant", "templates");
  fs.mkdirSync(templates, { recursive: true });
  fs.writeFileSync(path.join(templates, "crew.claude.md"), "t");
  const skill = path.join(tmp, ".config", "squadrant", "plugin", "skills", "s");
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, "SKILL.md"), "s");
  if (!fresh) {
    // A launch recorded today with the current template hash, so the script takes its "resume" path.
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    const templateHash = crypto.createHash("sha256").update("ts").digest("hex").slice(0, 16);
    fs.mkdirSync(path.join(tmp, "state"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "state", "sessions.json"), JSON.stringify({ workspaces: { "demo-ws": { lastLaunched: today, templateHash } } }));
  }
  const bin = path.join(tmp, "bin");
  fs.mkdirSync(bin, { recursive: true });
  const cmux = path.join(bin, "cmux");
  fs.writeFileSync(cmux, `#!/bin/bash\necho "$@" >> '${log}'\ncase "$1" in new-workspace) echo "OK workspace:9";; current-workspace) echo "workspace:1 caller";; esac\n`, { mode: 0o755 });
  const listing = existing ? '[{"name":"demo-ws","id":"workspace:5"}]' : "[]";
  fs.writeFileSync(path.join(bin, "squadrant"), `#!/bin/bash\necho '${listing}'\n`, { mode: 0o755 });
  execFileSync("bash", [SCRIPT, "demo-ws", tmp, "crew", ...(fresh ? ["--fresh"] : [])], {
    env: { PATH: `${bin}:${process.env.PATH}`, HOME: tmp, SQUADRANT_CMUX_BIN: cmux, SQUADRANT_STATE_DIR: path.join(tmp, "state") },
    stdio: "pipe",
  });
  return fs.existsSync(log) ? fs.readFileSync(log, "utf-8").trim().split("\n") : [];
}

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sq-spawn-ws-"));
  log = path.join(tmp, "cmux.log");
});
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("spawn-workspace.sh focus", () => {
  it("creates the workspace with --focus false and never selects a workspace", () => {
    const calls = runScript(false, true);
    const create = calls.find((c) => c.startsWith("new-workspace"));
    expect(create).toContain("--focus false");
    expect(calls.some((c) => c.startsWith("select-workspace"))).toBe(false);
    expect(calls.some((c) => c.startsWith("current-workspace"))).toBe(false);
  });

  it("leaves an existing workspace alone (no select-workspace, no respawn)", () => {
    const calls = runScript(true, false);
    expect(calls.some((c) => c.startsWith("select-workspace"))).toBe(false);
    expect(calls.some((c) => c.startsWith("new-workspace"))).toBe(false);
  });

  it("--fresh replaces a stale workspace without selecting anything", () => {
    const calls = runScript(true, true);
    expect(calls.some((c) => c.startsWith("close-workspace"))).toBe(true);
    expect(calls.find((c) => c.startsWith("new-workspace"))).toContain("--focus false");
    expect(calls.some((c) => c.startsWith("select-workspace"))).toBe(false);
  });
});
