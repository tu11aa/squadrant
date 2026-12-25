import { describe, it, expect } from "vitest";
import { ActivityTracker, sessionKey } from "../session-activity.js";
import type { HookSignal, FileSignal } from "../session-activity.js";

const PANE = "captain:p";
const hook = (o: Partial<HookSignal> & Pick<HookSignal, "event" | "at">): HookSignal => ({
  kind: "hook", paneKey: PANE, agent: "claude", project: "p", role: "captain", sessionId: "S1", ...o,
});
const file = (o: Partial<FileSignal> = {}): FileSignal => ({
  kind: "file", at: 100, agent: "claude", sessionId: "S1", pid: 10, procStart: "T0", activity: "idle", ...o,
});
const start = (t: ActivityTracker, o: Partial<HookSignal> = {}) =>
  t.applyHook(hook({ event: "SessionStart", source: "startup", at: 50, ...o }));

describe("ActivityTracker — identity and rebind", () => {
  it("binds a pane on SessionStart startup and keys the session <agent>:<sessionId>", () => {
    const t = new ActivityTracker();
    start(t);
    const p = t.get(PANE)!;
    expect(p.activity).toBe("starting");
    expect(sessionKey(p)).toBe("claude:S1");
  });

  it.each(["startup", "clear", "resume"])("rebinds on SessionStart %s", (source) => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "SessionStart", source, sessionId: "S2", at: 60 }));
    expect(t.get(PANE)!.sessionId).toBe("S2");
    expect(t.recentlyEnded()).toContain("claude:S1");
  });

  it("does not rebind or change activity on SessionStart compact", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "SessionStart", source: "compact", sessionId: "S9", at: 60 }));
    expect(t.get(PANE)!.sessionId).toBe("S1");
  });

  it("ignores hooks from a session the pane is not bound to", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "UserPromptSubmit", sessionId: "OLD", at: 70 }));
    expect(t.get(PANE)!.activity).toBe("starting");
  });

  it("same pid, new session id ends the old session and does not rebind from a file", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyFile(file({ at: 60 }));
    expect(t.applyFile(file({ sessionId: "S2", at: 70, activity: "busy" }))).toBe("applied");
    const p = t.get(PANE)!;
    expect(p.sessionId).toBeNull();
    expect(p.activity).toBe("starting");
    expect(t.recentlyEnded()).toContain("claude:S1");
    // the hook is what binds S2
    t.applyHook(hook({ event: "SessionStart", source: "clear", sessionId: "S2", at: 71 }));
    expect(t.get(PANE)!.sessionId).toBe("S2");
  });

  it("a session bound to its next task leaves the one before, and its file is read for the new one (#1269)", () => {
    const t = new ActivityTracker();
    const task = (id: string, at: number) => t.applyHook(hook({ event: "SessionStart", source: "resume", role: "task", paneKey: `task:p/${id}`, at }));
    task("t1", 50); t.applyFile(file({ at: 60 }));
    task("t2", 70); t.applyFile(file({ at: 80 }));
    expect(t.get("task:p/t1")).toBeUndefined();
    expect(t.get("task:p/t2")).toMatchObject({ activity: "idle", pid: 10 });
  });

  it("two panes never share state even when their cmux workspace would be the same", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "SessionStart", source: "startup", paneKey: "crew:t1", role: "crew", sessionId: "C1", at: 50 }));
    t.applyFile(file({ pid: 10, at: 60, activity: "busy" }));
    expect(t.get("crew:t1")!.activity).toBe("starting");
    expect(t.get(PANE)!.activity).toBe("busy");
  });
});

describe("ActivityTracker — activity reducer", () => {
  it("file reading sets busy → idle → waiting with waitingFor and source", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyFile(file({ at: 60, activity: "busy" }));
    expect(t.get(PANE)).toMatchObject({ activity: "busy", source: "session-file", pid: 10, procStart: "T0" });
    t.applyFile(file({ at: 70, activity: "idle" }));
    expect(t.get(PANE)!.activity).toBe("idle");
    t.applyFile(file({ at: 80, activity: "waiting", waitingFor: "permission prompt" }));
    expect(t.get(PANE)).toMatchObject({ activity: "waiting", waitingFor: "permission prompt" });
  });

  it("shell status keeps background work visible", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyFile(file({ at: 60, activity: "busy", backgroundWork: true }));
    expect(t.get(PANE)!.backgroundWork).toBe(true);
  });

  it("hooks drive activity when there is no status file (fallback)", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "UserPromptSubmit", at: 60 }));
    expect(t.get(PANE)).toMatchObject({ activity: "busy", source: "hook" });
    t.applyHook(hook({ event: "PermissionRequest", detail: "Bash", at: 70 }));
    expect(t.get(PANE)).toMatchObject({ activity: "waiting", waitingFor: "permission prompt (Bash)" });
    t.applyHook(hook({ event: "Stop", at: 80 }));
    expect(t.get(PANE)!.activity).toBe("idle");
  });

  it("the status file does not take away what a permission prompt is for (#1314)", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "PermissionRequest", detail: "Bash(ls)", at: 70 }));
    t.applyFile(file({ at: 71, activity: "waiting", waitingFor: "permission prompt" }));
    expect(t.get(PANE)!.waitingFor).toBe("permission prompt (Bash(ls))");
    t.applyFile(file({ at: 72, activity: "busy" }));
    t.applyFile(file({ at: 73, activity: "waiting", waitingFor: "permission prompt" }));
    expect(t.get(PANE)!.waitingFor).toBe("permission prompt");
  });

  it("StopFailure records the error without terminalizing the session", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "StopFailure", detail: "529 overloaded", at: 60 }));
    expect(t.get(PANE)).toMatchObject({ activity: "idle", lastError: "529 overloaded" });
  });

  it("blind spot: a rejected permission prompt (no hook) is cleared by the session file", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "PermissionRequest", at: 60 }));
    expect(t.get(PANE)!.activity).toBe("waiting");
    t.applyFile(file({ at: 90, activity: "busy" }));
    expect(t.get(PANE)).toMatchObject({ activity: "busy", waitingFor: undefined });
  });

  it("blind spot: Esc-interrupt (no Stop hook) is cleared by the session file", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "UserPromptSubmit", at: 60 }));
    t.applyFile(file({ at: 95, activity: "idle" }));
    expect(t.get(PANE)!.activity).toBe("idle");
  });

  it("an older file reading never regresses a newer hook-set state", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "PermissionRequest", at: 100 }));
    expect(t.applyFile(file({ at: 90, activity: "busy" }))).toBe("ignored");
    expect(t.get(PANE)!.activity).toBe("waiting");
  });

  it("a file reading older than the bind still replaces `starting`", () => {
    const t = new ActivityTracker();
    start(t, { at: 100 });
    t.applyFile(file({ at: 90, activity: "idle" }));
    expect(t.get(PANE)!.activity).toBe("idle");
  });

  it("a file for an unknown session is reported unbound for adapter discovery", () => {
    expect(new ActivityTracker().applyFile(file())).toBe("unbound");
  });

  it("discover binds a pane with no live occupant but never steals a live one", () => {
    const t = new ActivityTracker();
    const d = { paneKey: PANE, agent: "claude", project: "p", role: "captain" as const, sig: file() };
    expect(t.discover(d)).toBe(true);
    expect(t.get(PANE)).toMatchObject({ sessionId: "S1", pid: 10, source: "session-file" });
    expect(t.discover({ ...d, sig: file({ sessionId: "S2" }) })).toBe(false);
  });
});

describe("ActivityTracker — pid floor", () => {
  const boot = () => {
    const t = new ActivityTracker();
    start(t);
    t.applyFile(file({ at: 60, activity: "busy" }));
    return t;
  };

  it("a dead process is gone, never idle (SIGKILL: no SessionEnd)", () => {
    const t = boot();
    t.sweep(200, () => "dead");
    expect(t.get(PANE)).toMatchObject({ activity: "gone", source: "pid-floor" });
  });

  it("a dead process after SessionEnd is ended", () => {
    const t = boot();
    t.applyHook(hook({ event: "SessionEnd", detail: "logout", at: 150 }));
    expect(t.get(PANE)!.activity).toBe("ended");
    t.sweep(200, () => "dead");
    expect(t.get(PANE)!.activity).toBe("ended");
  });

  it("pid reuse (same pid, different start time) is gone, not alive", () => {
    const t = boot();
    t.sweep(200, (pid, start) => (pid === 10 && start === "T0" ? "reused" : "alive"));
    expect(t.get(PANE)!.activity).toBe("gone");
  });

  it("an alive process leaves the state untouched — the floor never asserts idle", () => {
    const t = boot();
    t.sweep(200, () => "alive");
    expect(t.get(PANE)!.activity).toBe("busy");
  });

  it("a gone session stays gone against late file readings", () => {
    const t = boot();
    t.sweep(200, () => "dead");
    expect(t.applyFile(file({ at: 300, activity: "idle" }))).toBe("ignored");
    expect(t.get(PANE)!.activity).toBe("gone");
  });

  it("fallback mode: a hook-only busy that went quiet expires to unknown, a file-driven one does not", () => {
    const t = new ActivityTracker({ busyStaleMs: 1000 });
    start(t);
    t.applyHook(hook({ event: "UserPromptSubmit", at: 60 }));
    t.sweep(5000, () => "alive");
    expect(t.get(PANE)!.activity).toBe("unknown");

    const t2 = new ActivityTracker({ busyStaleMs: 1000 });
    start(t2);
    t2.applyFile(file({ at: 60, activity: "busy" }));
    t2.sweep(5000, () => "alive");
    expect(t2.get(PANE)!.activity).toBe("busy");
  });
});

describe("ActivityTracker — #1186 review fixes", () => {
  it("F2: a relaunch (SessionStart startup/resume) never inherits the old pid, so a sweep before the new file can't mark it gone", () => {
    for (const source of ["startup", "resume"]) {
      const t = new ActivityTracker();
      start(t);
      t.applyFile(file({ at: 60 })); // old process: pid 10
      t.applyHook(hook({ event: "SessionStart", source, sessionId: "S2", at: 70 })); // new process
      expect(t.get(PANE)!.pid).toBeNull();
      t.sweep(80, (pid) => (pid === 10 ? "dead" : "alive")); // the old pid is dead
      expect(t.get(PANE)!.activity).toBe("starting");
      t.applyFile(file({ sessionId: "S2", pid: 20, procStart: "T1", at: 90, activity: "idle" }));
      expect(t.get(PANE)).toMatchObject({ activity: "idle", pid: 20, procStart: "T1", sessionId: "S2" });
    }
  });

  it("F2: /clear (same process) keeps the pid, so the floor still covers the new session", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyFile(file({ at: 60 }));
    t.applyHook(hook({ event: "SessionStart", source: "clear", sessionId: "S2", at: 70 }));
    expect(t.get(PANE)).toMatchObject({ pid: 10, procStart: "T0" });
  });

  it("an older reading (a dead process's leftover file) never overwrites a known process identity", () => {
    const t = new ActivityTracker();
    start(t, { source: "resume" });
    t.applyFile(file({ pid: 20, procStart: "T1", at: 90, activity: "busy" }));
    t.applyHook(hook({ event: "PermissionRequest", at: 100 }));
    expect(t.applyFile(file({ pid: 10, procStart: "T0", at: 50 }))).toBe("ignored");
    expect(t.get(PANE)).toMatchObject({ pid: 20, procStart: "T1", activity: "waiting" });
  });

  it("an unchanged re-reading does not rewrite activity.json", () => {
    let writes = 0;
    const t = new ActivityTracker({ path: "/x", readFile: () => undefined, writeFile: () => { writes++; } });
    start(t);
    t.applyFile(file({ at: 60 }));
    const before = writes;
    t.applyFile(file({ at: 60 }));
    t.applyFile(file({ at: 60 }));
    expect(writes).toBe(before);
  });

  it("F5: identity from a file whose status can't be trusted still arms the floor", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyHook(hook({ event: "Stop", at: 60 }));
    t.applyIdentity({ agent: "claude", sessionId: "S1", pid: 10, procStart: "T0" });
    expect(t.get(PANE)).toMatchObject({ activity: "idle", source: "hook", pid: 10, procStart: "T0" });
    t.sweep(100, () => "dead");
    expect(t.get(PANE)!.activity).toBe("gone");
  });

  it("F5: identity for a session no pane is bound to binds nothing", () => {
    const t = new ActivityTracker();
    t.applyIdentity({ agent: "claude", sessionId: "S1", pid: 10, procStart: "T0" });
    expect(t.all()).toHaveLength(0);
  });

  it("liveness records carry the floor's verdict, so a reused pid never reads alive", () => {
    const t = new ActivityTracker();
    start(t);
    t.applyFile(file({ at: 60 }));
    expect(t.livenessRecords()[0].pidAlive).toBeUndefined();
    t.sweep(100, () => "reused");
    expect(t.livenessRecords()[0]).toMatchObject({ pid: 10, pidAlive: false });
  });
});

describe("ActivityTracker — daemon restart", () => {
  const roundTrip = (setup: (t: ActivityTracker) => void) => {
    let disk = "";
    const io = { path: "/x", readFile: () => disk || undefined, writeFile: (_p: string, c: string) => { disk = c; } };
    const a = new ActivityTracker(io);
    setup(a);
    const b = new ActivityTracker(io);
    b.load();
    return b;
  };

  it("busy and idle come back as unknown (source restored), identity retained", () => {
    const b = roundTrip((t) => { start(t); t.applyFile(file({ at: 60, activity: "busy" })); });
    expect(b.get(PANE)).toMatchObject({ activity: "unknown", source: "restored", sessionId: "S1", pid: 10, procStart: "T0" });
  });

  it("waiting and the last error are restored", () => {
    const b = roundTrip((t) => {
      start(t);
      t.applyHook(hook({ event: "StopFailure", detail: "boom", at: 55 }));
      t.applyHook(hook({ event: "PermissionRequest", at: 60 }));
    });
    expect(b.get(PANE)).toMatchObject({ activity: "waiting", waitingFor: "permission prompt", lastError: "boom" });
  });

  it("ended and gone sessions are not restored", () => {
    const b = roundTrip((t) => { start(t); t.applyFile(file()); t.sweep(300, () => "dead"); });
    expect(b.get(PANE)).toBeUndefined();
  });

  it("a fresh file reading replaces a restored unknown even with an old timestamp", () => {
    const b = roundTrip((t) => { start(t, { at: 500 }); t.applyHook(hook({ event: "UserPromptSubmit", at: 600 })); });
    b.applyFile(file({ at: 10, activity: "idle" }));
    expect(b.get(PANE)).toMatchObject({ activity: "idle", source: "session-file" });
  });

  it("a restored session whose process died while the daemon was down becomes gone", () => {
    const b = roundTrip((t) => { start(t); t.applyFile(file({ at: 60, activity: "busy" })); });
    b.sweep(900, () => "dead");
    expect(b.get(PANE)!.activity).toBe("gone");
  });
});
