import fs from "node:fs";
import path from "node:path";
import { stateRoot } from "@squadrant/shared";
import { describe, it, expect, afterEach } from "vitest";
import { mkdtempSync, mkdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ActivityTracker } from "@squadrant/core";
import {
  parseClaudeSessionFile, makeFloorProbe, sameProcessStart, roleFromArgv, ClaudeActivityAdapter, readClaudeLiveness,
} from "../activity-adapter.js";

const file = (o: Record<string, unknown> = {}) => JSON.stringify({
  sessionId: "S1", procStart: "Thu Nov 26 13:36:10 2026", version: "2.1.332", cwd: "/w/p",
  status: "idle", statusUpdatedAt: 100, ...o,
});

describe("parseClaudeSessionFile — version gate", () => {
  it("maps busy/shell/idle/waiting", () => {
    const p = (o: Record<string, unknown>) => parseClaudeSessionFile("7.json", file(o), 5);
    expect(p({ status: "busy" })).toMatchObject({ ok: true, signal: { activity: "busy", pid: 7, at: 100 } });
    expect(p({ status: "shell" })).toMatchObject({ ok: true, signal: { activity: "busy", backgroundWork: true } });
    expect(p({ status: "waiting", waitingFor: "permission prompt" })).toMatchObject({ ok: true, signal: { activity: "waiting", waitingFor: "permission prompt" } });
  });
  it("takes the pid from the filename, not the body", () => {
    expect(parseClaudeSessionFile("9.json", file({ pid: 1 }), 5)).toMatchObject({ ok: true, signal: { pid: 9 } });
  });
  it("rejects a Claude older than the gate", () => {
    expect(parseClaudeSessionFile("7.json", file({ version: "2.0.9" }), 5)).toMatchObject({ ok: false });
  });
  it("rejects a file with no version", () => {
    expect(parseClaudeSessionFile("7.json", file({ version: undefined }), 5)).toMatchObject({ ok: false });
  });
  it("never guesses idle from an unknown or missing status", () => {
    expect(parseClaudeSessionFile("7.json", file({ status: "thinking-hard" }), 5)).toMatchObject({ ok: false });
    expect(parseClaudeSessionFile("7.json", file({ status: undefined }), 5)).toMatchObject({ ok: false });
  });
  it("treats a torn write as unusable, not an error", () => {
    expect(parseClaudeSessionFile("7.json", "{\"sess", 5)).toMatchObject({ ok: false, reason: "torn write" });
  });
  it("uses `now` when statusUpdatedAt is absent", () => {
    expect(parseClaudeSessionFile("7.json", file({ statusUpdatedAt: undefined }), 55)).toMatchObject({ signal: { at: 55 } });
  });
  it("normalises ps-style double-space start times", () => {
    expect(parseClaudeSessionFile("7.json", file({ procStart: "Thu Nov  5 13:36:10 2026" }), 5)).toMatchObject({ signal: { procStart: "Thu Nov 5 13:36:10 2026" } });
  });
});

describe("makeFloorProbe — pid + start time", () => {
  it("dead pid → dead", () => {
    expect(makeFloorProbe({ exists: () => false })(5, "T")).toBe("dead");
  });
  it("same start time → alive; different start time (pid reused) → reused", () => {
    const T = "Sun Nov 29 11:42:26 2026";
    expect(makeFloorProbe({ exists: () => true, startOf: () => T })(5, T)).toBe("alive");
    expect(makeFloorProbe({ exists: () => true, startOf: () => "Mon Nov 30 01:00:00 2026" })(5, T)).toBe("reused");
  });
  it("tolerates 1 s rounding between Claude's procStart and ps lstart (live bug: timezone)", () => {
    expect(sameProcessStart("Sun Nov 29 11:42:26 2026", "Sun Nov 29 11:42:27 2026")).toBe(true);
    // the +07:00 reading of the same instant is NOT the same instant — ps must be asked in UTC
    expect(sameProcessStart("Sun Nov 29 11:42:26 2026", "Sun Nov 29 18:42:26 2026")).toBe(false);
    expect(sameProcessStart("garbage", "Sun Nov 29 18:42:26 2026")).toBe(true);
  });
  it("a failing ps never invents a death", () => {
    expect(makeFloorProbe({ exists: () => true, startOf: () => undefined })(5, "T")).toBe("alive");
  });
  it("re-verifies the start time only every verifyEveryMs", () => {
    let calls = 0; let t = 0;
    const probe = makeFloorProbe({ exists: () => true, startOf: () => { calls++; return "T"; }, now: () => t, verifyEveryMs: 1000 });
    probe(5, "T"); probe(5, "T"); t = 2000; probe(5, "T");
    expect(calls).toBe(2);
  });
});

describe("roleFromArgv", () => {
  it("reads the launch template", () => {
    expect(roleFromArgv("claude --append-system-prompt-file /x/templates/captain.claude.md -c")).toBe("captain");
    expect(roleFromArgv("claude --append-system-prompt-file /x/templates/crew.claude.md")).toBe("crew");
    expect(roleFromArgv("claude")).toBeUndefined();
  });
});

describe("ClaudeActivityAdapter.poll", () => {
  const mk = (files: Record<string, string>, over: Partial<ConstructorParameters<typeof ClaudeActivityAdapter>[0]> = {}) => {
    const t = new ActivityTracker();
    const a = new ClaudeActivityAdapter({
      projects: () => ({ p: { path: "/w/p" } }), pollMs: 0, now: () => 1000,
      readdir: () => Object.keys(files), readFile: (n) => files[n],
      probe: () => "alive", argvOf: () => "claude --append-system-prompt-file /t/captain.claude.md",
      ...over,
    });
    a.start(t);
    return { t, a };
  };

  it("discovers a live captain no hook has reported and tracks it from the file", () => {
    const { t, a } = mk({ "7.json": file({ status: "busy" }) });
    a.poll();
    expect(t.get("captain:p")).toMatchObject({ sessionId: "S1", pid: 7, activity: "busy", source: "session-file" });
  });

  it("tells Patrol of a session file that stays unreadable, not of one that is being written", () => {
    const inbox = path.join(stateRoot(), "patrol", "inbox");
    const told = () => (fs.existsSync(inbox) ? fs.readdirSync(inbox).length : 0);
    const files: Record<string, string> = { "7.json": '{"sess' };
    const { a } = mk(files);
    a.poll();
    files["7.json"] = '{"sessionId": "S1", "pr';
    a.poll();
    files["7.json"] = file();
    a.poll();
    expect(told()).toBe(0);
    files["7.json"] = '{"sess';
    a.poll();
    a.poll();
    a.poll();
    expect(told()).toBe(1);
    // A `claude -p` run writes no status, ever.
    files["7.json"] = JSON.stringify({ ...(JSON.parse(file()) as object), status: undefined });
    a.poll();
    expect(told()).toBe(1);
    files["7.json"] = file({ status: "dreaming" });
    a.poll();
    expect(told()).toBe(2);
  });

  it("does not discover a session that is not a captain of a registered project", () => {
    const { t, a } = mk({ "7.json": file() }, { argvOf: () => "claude" });
    a.poll();
    expect(t.all()).toHaveLength(0);
    const o = mk({ "7.json": file({ cwd: "/elsewhere" }) });
    o.a.poll();
    expect(o.t.all()).toHaveLength(0);
  });

  it("a dead process is reported gone by the floor, not left idle", () => {
    let alive = true;
    const { t, a } = mk({ "7.json": file() }, { probe: () => (alive ? "alive" : "dead") });
    a.poll();
    expect(t.get("captain:p")!.activity).toBe("idle");
    alive = false;
    a.poll();
    expect(t.get("captain:p")!.activity).toBe("gone");
  });

  it("reports the version gate on health() and keeps running (hook fallback)", () => {
    const { a } = mk({ "7.json": file({ version: "1.9.0" }) });
    a.poll();
    expect(a.health().error).toMatch(/hook fallback/);
  });

  it("a missing sessions dir surfaces on health, never throws", () => {
    const { a } = mk({}, { readdir: () => { throw new Error("ENOENT"); } });
    expect(() => a.poll()).not.toThrow();
    expect(a.health().error).toBe("ENOENT");
  });
});

describe("ClaudeActivityAdapter — #1186 review fixes", () => {
  const CAPTAIN_ARGV = "claude --append-system-prompt-file /t/captain.claude.md";
  const CREW_ARGV = "claude --append-system-prompt-file /t/crew.claude.md";
  const mk = (files: Record<string, string>, over: Partial<ConstructorParameters<typeof ClaudeActivityAdapter>[0]> = {}) => {
    const t = new ActivityTracker();
    const a = new ClaudeActivityAdapter({
      projects: () => ({ p: { path: "/w/p" } }), pollMs: 0, now: () => 1000,
      readdir: () => Object.keys(files), readFile: (n) => files[n],
      probe: () => "alive", argvOf: () => CAPTAIN_ARGV,
      ...over,
    });
    a.start(t);
    return { t, a };
  };
  const bindCaptain = (t: ActivityTracker, sessionId = "S1") => t.applyHook({
    kind: "hook", at: 50, paneKey: "captain:p", agent: "claude", project: "p", role: "captain", event: "SessionStart", source: "startup", sessionId,
  });

  let tmp: string | undefined;
  afterEach(() => { if (tmp) rmSync(tmp, { recursive: true, force: true }); tmp = undefined; });

  it("F0: discovers a captain whose configured project path is a symlink of the session's real cwd", () => {
    tmp = mkdtempSync(join(tmpdir(), "act-f0-"));
    mkdirSync(join(tmp, "real"));
    symlinkSync(join(tmp, "real"), join(tmp, "link"));
    const { t, a } = mk({ "7.json": file({ cwd: realpathSync(join(tmp, "real")) }) }, { projects: () => ({ p: { path: join(tmp!, "link") } }) });
    a.poll();
    expect(t.get("captain:p")).toMatchObject({ project: "p", pid: 7 });
  });

  it("F5: a version-gated file still hands its pid to the floor (hook fallback keeps the floor)", () => {
    let alive = true;
    const { t, a } = mk({ "7.json": file({ version: "1.9.0" }) }, { probe: () => (alive ? "alive" : "dead") });
    bindCaptain(t);
    a.poll();
    expect(t.get("captain:p")).toMatchObject({ activity: "starting", pid: 7 });
    alive = false;
    a.poll();
    expect(t.get("captain:p")!.activity).toBe("gone");
  });

  it("F6: discovers a crew no SessionStart reported (started before the upgrade) by its worktree cwd", () => {
    const crews = () => [{ id: "t1", project: "p", cwd: "/w/p/.worktrees/x" }, { id: "t2", project: "p", cwd: "/w/p/.worktrees/y" }];
    const { t, a } = mk({ "7.json": file({ cwd: "/w/p/.worktrees/x" }) }, { argvOf: () => CREW_ARGV, crews });
    a.poll();
    expect(t.get("crew:t1")).toMatchObject({ role: "crew", project: "p", pid: 7, sessionId: "S1" });
  });

  it("F6: an ambiguous crew cwd binds nothing", () => {
    const crews = () => [{ id: "t1", project: "p", cwd: "/w/p" }, { id: "t2", project: "p", cwd: "/w/p" }];
    const { t, a } = mk({ "7.json": file() }, { argvOf: () => CREW_ARGV, crews });
    a.poll();
    expect(t.all()).toHaveLength(0);
  });

  it("skips a leftover file of a dead process, so it can't steal the pane's identity", () => {
    const { t, a } = mk({
      "7.json": file({ status: "idle", statusUpdatedAt: 100 }),
      "8.json": file({ status: "busy", statusUpdatedAt: 200 }),
    }, { probe: (pid) => (pid === 8 ? "dead" : "alive") });
    bindCaptain(t);
    a.poll();
    expect(t.get("captain:p")).toMatchObject({ pid: 7, activity: "idle" });
  });

  it("the daemon's own peer file is not a session and never reads as hook fallback", () => {
    const { a } = mk({ "9.json": JSON.stringify({ pid: 9, sessionId: "X", name: "squadrantd", kind: "daemon", peerProtocol: 1 }) });
    a.poll();
    expect(a.health().error).toBeNull();
  });

  it("asks ps for a process's role once per process, not every poll", () => {
    let calls = 0;
    const { a } = mk({ "7.json": file() }, { argvOf: () => { calls++; return "claude"; } });
    a.poll(); a.poll(); a.poll();
    expect(calls).toBe(1);
  });
});

describe("readClaudeLiveness (no cmux store)", () => {
  it("lists live captain sessions from their own files and skips dead pids", () => {
    const files = { "7.json": file(), "8.json": file({ sessionId: "S2" }) };
    const recs = readClaudeLiveness({ p: { path: "/w/p" } }, {
      readdir: () => Object.keys(files), readFile: (n) => files[n as keyof typeof files],
      probe: (pid) => (pid === 7 ? "alive" : "dead"),
      argvOf: () => "claude --append-system-prompt-file /t/captain.claude.md",
    });
    expect(recs).toEqual([{ role: "captain", project: "p", pid: 7, sessionId: "S1", present: true }]);
  });
  it("throws when the sessions dir cannot be listed", () => {
    expect(() => readClaudeLiveness({}, { readdir: () => { throw new Error("boom"); } })).toThrow(/could not read/);
  });
});
