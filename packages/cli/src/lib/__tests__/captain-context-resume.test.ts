import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { captainResumeSessionId, withClaudeResume } from "../captain-context.js";

// #867: a claude captain resumes its own recorded session, never a side session's.

let root = "";
const saved = { ws: process.env.SQUADRANT_WORKSPACE_DIR, cfg: process.env.SQUADRANT_CONFIG };

function record(sessionId: string, startedAt: string, transcript = true) {
  const t = path.join(root, "transcripts", `${sessionId}.jsonl`);
  if (transcript) { fs.mkdirSync(path.dirname(t), { recursive: true }); fs.writeFileSync(t, "{}\n"); }
  fs.mkdirSync(path.join(root, "ws", "p"), { recursive: true });
  fs.appendFileSync(path.join(root, "ws", "p", "captain-sessions.jsonl"),
    JSON.stringify({ sessionId, project: "p", agent: "claude", startedAt, cwd: "/repo", transcriptPath: t }) + "\n");
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "captain-resume-"));
  process.env.SQUADRANT_WORKSPACE_DIR = path.join(root, "ws");
  process.env.SQUADRANT_CONFIG = path.join(root, "config.json");
  fs.writeFileSync(process.env.SQUADRANT_CONFIG, JSON.stringify({ projects: {} }));
});

afterEach(() => {
  for (const [k, v] of [["SQUADRANT_WORKSPACE_DIR", saved.ws], ["SQUADRANT_CONFIG", saved.cfg]] as const) {
    if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe("captainResumeSessionId (#867)", () => {
  it("picks the newest registered captain session with a transcript", () => {
    record("cap-old", "2026-12-07T01:00:00.000Z");
    record("cap-new", "2026-12-07T02:00:00.000Z");
    record("cap-gone", "2026-12-07T03:00:00.000Z", false);
    expect(captainResumeSessionId("p", new Set())).toBe("cap-new");
  });

  it("never a session a side record owns (a side session once run as the captain is in the registry too)", () => {
    record("cap", "2026-12-07T01:00:00.000Z");
    record("side-rs3", "2026-12-07T02:00:00.000Z");
    expect(captainResumeSessionId("p", new Set(["side-rs3"]))).toBe("cap");
  });

  it("undefined when nothing is recorded (the caller keeps -c)", () => {
    expect(captainResumeSessionId("p", new Set())).toBeUndefined();
  });
});

describe("withClaudeResume", () => {
  it("turns a fresh claude command into a resume of that session, flags unchanged", () => {
    expect(withClaudeResume("claude -n squadrant-captain-p --model opus", "abc")).toBe("claude --resume abc -n squadrant-captain-p --model opus");
    expect(() => withClaudeResume("opencode --port 1", "abc")).toThrow(/not a claude command/);
  });
});
