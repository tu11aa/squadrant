import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

// A Node without node:sqlite must run everything but the document catalog (needs `pnpm build`).
const bin = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../../../dist/index.js");
const NEEDS = `the document catalog needs Node 22.13 or newer (running ${process.version})`;

describe("built CLI on a Node without node:sqlite", () => {
  let home: string, ws: string, doc: string, transcript: string;
  const run = (flags: string[], args: string[], input = "") =>
    spawnSync(process.execPath, [...flags, bin, ...args], {
      input, cwd: home, encoding: "utf-8",
      env: { PATH: process.env.PATH, HOME: home, SQUADRANT_WORKSPACE_DIR: ws, SQUADRANT_DAEMON_SKIP: "1", SQUADRANT_CREW_PROJECT: "demo" },
    });
  const without = (args: string[], input?: string) => run(["--no-experimental-sqlite"], args, input);

  beforeAll(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "sq-nosqlite-")));
    ws = path.join(home, "workspace");
    doc = path.join(ws, "demo", "artifacts", "note.md");
    transcript = path.join(home, "transcript.jsonl");
    fs.mkdirSync(path.dirname(doc), { recursive: true });
    fs.writeFileSync(doc, "# note\n");
    fs.writeFileSync(transcript, "");
    fs.mkdirSync(path.join(home, ".config", "squadrant"), { recursive: true });
    fs.writeFileSync(path.join(home, ".config", "squadrant", "config.json"), JSON.stringify({ projects: { demo: { path: home, captainName: "c" } }, defaults: {} }));
    const made = run([], ["workspace", "reconcile"]); // a catalog made by a newer Node
    expect(made.status, made.stderr).toBe(0);
  });
  afterAll(() => fs.rmSync(home, { recursive: true, force: true }));

  it("prints its version", () => {
    expect(without(["--version"]).status).toBe(0);
  });

  it("runs an ordinary command", () => {
    const r = without(["projects", "list"]);
    expect(r.status, r.stderr).toBe(0);
    expect(r.stdout).toContain("demo");
  });

  it.each([["stop"], ["workspace-session-start"], ["workspace-record"], ["workspace-turn-end"]])("hook %s exits 0 and says nothing", (sub) => {
    const r = without(["hooks", "claude", sub], JSON.stringify({ session_id: "s1", transcript_path: transcript, cwd: home, source: "startup", tool_name: "Write", tool_input: { file_path: doc } }));
    expect({ status: r.status, stdout: r.stdout, stderr: r.stderr }).toEqual({ status: 0, stdout: "", stderr: "" });
  });

  it("a workspace command says what it needs, on one line", () => {
    const r = without(["workspace", "status"]);
    expect(r.status).toBe(1);
    expect(r.stderr.trim().split("\n").at(-1)).toContain(NEEDS); // after any config notice
    expect(r.stderr).not.toContain("    at ");
  });
});
