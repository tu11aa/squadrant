// #1179: captain restart — quick (same surface) and fresh, one delivery hold, failure keeps the hold.
import { describe, it, expect, vi } from "vitest";
import { createCaptainRestart, type CaptainRestartHost } from "../captain-restart.js";
import { createCaptainHold } from "../captain-hold.js";
import { DeferDelivery, SubmitUnconfirmed } from "../../delivery/defer-delivery.js";
import type { DaemonSurfaceDriver } from "../../interfaces.js";
import type { SessionActivity } from "../../session-activity.js";

const SURFACE = { workspaceId: "workspace:1", surfaceId: "surface:2", title: "demo-captain" };
const BUSY = "✻ Cogitating… (12s · ↓ 1.2k tokens · esc to interrupt)\n╭──╮\n│ > │\n╰──╯";
const IDLE = "╭──╮\n│ > │\n╰──╯\n  ⏵⏵ accept edits on";
const OLD_SOCK = "/tmp/cc-socks/squadrant-captain-demo.sock";

function session(over: Partial<SessionActivity> = {}): SessionActivity {
  return {
    paneKey: "captain:demo", agent: "claude", project: "demo", role: "captain",
    sessionId: "old", pid: 100, procStart: "Mon Dec  1 10:00:00 2026", activity: "idle", source: "session-file", at: 1, ...over,
  };
}

function harness(o: { moved?: () => { idle: boolean } | undefined; keepsSession?: boolean; box?: () => "empty" | "draft" | "dialog" | undefined; plugin?: unknown; agent?: string; screens?: string[]; send?: (text: string) => Promise<void>; channel?: boolean; launchLine?: () => Promise<string> } = {}) {
  let t = 1_000;
  const logs: string[] = [];
  const notices: string[] = [];
  const screens = [...(o.screens ?? [IDLE])];
  let act: SessionActivity | undefined = session();
  const alive = new Set<number>([100]);
  const live = new Set<string>([OLD_SOCK]);
  const sent: string[] = [];
  const typed: string[] = [];
  const signals: number[] = [];
  const cmux = {
    readPaneScreen: async () => (screens.length > 1 ? screens.shift()! : screens[0]),
    send: vi.fn(async (_s: unknown, text: string) => { sent.push(text); await o.send?.(text); }),
  } as unknown as DaemonSurfaceDriver;
  const host: CaptainRestartHost = {
    launchLine: o.launchLine ?? (async () => "cd '/p' && SQUADRANT_ROLE=captain claude --fresh"),
    typeLine: async (_s, line) => { typed.push(line); },
    paneEnv: async () => ({ CMUX_WORKSPACE_ID: "WS-UUID", CMUX_SURFACE_ID: "SF-UUID" }),
    launchFresh: vi.fn(async () => {}),
    captainSocket: () => OLD_SOCK,
    ...(o.moved ? { movedAway: o.moved } : {}),
    ...(o.keepsSession ? { inputState: async () => (o.box ? o.box() : "empty" as const) } : {}),
    socketLive: async (p) => live.has(p),
    processAlive: (pid) => alive.has(pid),
  };
  const hold = createCaptainHold({ now: () => t });
  const r = createCaptainRestart({
    cmux, log: (l) => logs.push(l), hold,
    resolveSurface: async () => SURFACE,
    activity: () => act,
    agentFor: () => o.agent ?? "claude",
    plugin: o.plugin as never,
    signal: (pid) => { signals.push(pid); },
    channelExpected: () => o.channel ?? true,
    ...(o.keepsSession ? { keepsSession: true } : {}),
    host: () => host,
    notify: async (_p, text) => { notices.push(text); },
    now: () => t,
  });
  return {
    r, hold, host, logs, notices, sent, typed, signals, alive, live,
    set: (a: SessionActivity | undefined) => { act = a; },
    advance: (ms: number) => { t += ms; },
    ticks: async (n: number) => { for (let i = 0; i < n; i++) await r.tick(); },
  };
}

/** Old session ends (/exit → SessionEnd, process gone, socket released). */
function exitOld(h: ReturnType<typeof harness>) {
  h.set(session({ activity: "ended", endSeen: true }));
  h.alive.delete(100);
  h.live.delete(OLD_SOCK);
}
/** New session comes up in the same pane (SessionStart startup → file → idle; socket live). */
function newUp(h: ReturnType<typeof harness>) {
  h.set(session({ sessionId: "new", pid: 200, activity: "idle" }));
  h.live.add(OLD_SOCK);
}

describe("restart into a role, same conversation (#1298)", () => {
  it("ends the process with SIGTERM, types nothing into the live session, and is up when a new process has the same id", async () => {
    const h = harness({ keepsSession: true });
    h.r.request("demo");
    await h.ticks(2);
    expect([h.signals, h.sent]).toEqual([[100], []]);
    await h.ticks(2);
    expect(h.typed).toEqual([]); // still ending
    exitOld(h);
    await h.ticks(2);
    expect(h.typed).toHaveLength(1);
    h.live.add(OLD_SOCK);
    h.set(session({ pid: null, activity: "starting" })); // SessionStart(resume): same id, process not known yet
    await h.ticks(1);
    expect(h.r.state("demo")?.phase).toBe("relaunching");
    h.set(session({ pid: 200, procStart: "Mon Dec  1 11:00:00 2026" }));
    await h.ticks(1);
    expect(h.r.state("demo")).toBeUndefined();
  });
  it("waits for text that was typed and not sent, and gives up when it cannot see the box", async () => {
    let box: "draft" | "empty" | undefined = "draft";
    const h = harness({ keepsSession: true, box: () => box });
    h.r.request("demo");
    await h.ticks(10);
    expect(h.signals).toEqual([]);
    box = "empty";
    await h.ticks(2);
    expect(h.signals).toEqual([100]);
    const blind = harness({ keepsSession: true, box: () => undefined });
    blind.r.request("demo");
    await blind.ticks(30);
    expect(blind.signals).toEqual([]);
    expect(blind.r.state("demo")).toMatchObject({ phase: "failed", error: expect.stringContaining("could not be read") });
  });
  it("never stops a session with an open question or dialog", async () => {
    const h = harness({ keepsSession: true });
    h.set(session({ activity: "waiting" }));
    h.r.request("demo");
    await h.ticks(5);
    expect(h.signals).toEqual([]);
  });
});

describe("captain restart (#1179)", () => {
  it("quick: holds delivery at once, waits for idle, /exit, waits for the end + socket release, types the launch line, lifts once the new session is up", async () => {
    const h = harness({ screens: [BUSY, BUSY, IDLE] });
    expect(h.r.request("demo")).toEqual({ status: "queued", mode: "quick" });
    expect(h.hold.held("demo")).toBe(true); // held before anything else happens

    await h.ticks(2); // busy
    expect(h.sent).toEqual([]);
    await h.ticks(2); // idle x2 → /exit
    expect(h.sent).toEqual(["/exit"]);
    expect(h.r.state("demo")?.phase).toBe("stopping");

    await h.ticks(1); // not ended yet
    expect(h.typed).toEqual([]);
    h.set(session({ activity: "ended", endSeen: true }));
    h.alive.delete(100);
    await h.ticks(1); // ended, but the socket still accepts
    expect(h.r.state("demo")?.phase).toBe("stopping");
    h.live.delete(OLD_SOCK);
    await h.ticks(1); // released → relaunching
    await h.ticks(1); // types the line
    expect(h.typed).toEqual(["export CMUX_WORKSPACE_ID='WS-UUID' CMUX_SURFACE_ID='SF-UUID'; cd '/p' && SQUADRANT_ROLE=captain claude --fresh"]);
    expect(h.hold.held("demo")).toBe(true);

    h.set(session({ sessionId: "new", pid: 200, activity: "starting", procStart: null }));
    await h.ticks(1); // new session, socket not live yet
    expect(h.hold.held("demo")).toBe(true);
    h.live.add(OLD_SOCK);
    await h.ticks(1);
    expect(h.hold.held("demo")).toBe(false);
    expect(h.r.state("demo")).toBeUndefined();
    expect(h.notices).toEqual([]);
  });

  it("a second request while one is in progress is not queued again", async () => {
    const h = harness({ screens: [BUSY] });
    h.r.request("demo");
    expect(h.r.request("demo")).toEqual({ status: "pending", mode: "quick", phase: "waiting-idle" });
  });

  it("the send guard (draft / open prompt) defers /exit — nothing is stopped until the box is clear", async () => {
    let calls = 0;
    const h = harness({ send: async () => { if (++calls === 1) throw new DeferDelivery(null, "draft"); } });
    h.r.request("demo");
    await h.ticks(2);
    expect(h.r.state("demo")?.phase).toBe("waiting-idle");
    await h.ticks(2);
    expect(h.r.state("demo")?.phase).toBe("stopping");
  });

  it("an unconfirmed /exit submit still moves on to the stop wait (SIGTERM covers it if it did not land)", async () => {
    const h = harness({ send: async () => { throw new SubmitUnconfirmed(); } });
    h.r.request("demo");
    await h.ticks(2);
    expect(h.r.state("demo")?.phase).toBe("stopping");
    expect(h.sent).toEqual(["/exit"]);
  });

  it("native activity says busy (a turn the pane hides) → not idle", async () => {
    const h = harness({ screens: [IDLE] });
    h.set(session({ activity: "busy" }));
    h.r.request("demo");
    await h.ticks(4);
    expect(h.sent).toEqual([]);
    h.set(session({ activity: "busy", backgroundWork: true })); // a background shell only: the turn is over
    await h.ticks(2);
    expect(h.sent).toEqual(["/exit"]);
  });

  it("a captain moved to the background: waits for the moved session's turn, types nothing, ends the process left in the tab (#1266)", async () => {
    let idle = false;
    const h = harness({ moved: () => ({ idle }) });
    h.r.request("demo");
    await h.ticks(5);
    expect([h.signals, h.sent]).toEqual([[], []]); // the handoff is still being written there
    idle = true;
    await h.ticks(2);
    expect([h.signals, h.sent]).toEqual([[100], []]);
    exitOld(h);
    await h.ticks(2);
    expect(h.typed).toHaveLength(1);
    newUp(h);
    await h.ticks(1);
    expect(h.r.state("demo")).toBeUndefined();
  });

  it("falls back to SIGTERM on the verified pid when /exit does not end the session", async () => {
    const h = harness();
    h.r.request("demo");
    await h.ticks(2);
    h.advance(21_000);
    await h.ticks(1);
    expect(h.signals).toEqual([100]);
    exitOld(h);
    await h.ticks(2);
    expect(h.typed).toHaveLength(1);
  });

  it("failure: the launch never brings a new session up → restart-failed, hold stays, operator told; a re-run skips the stop step", async () => {
    const h = harness();
    h.r.request("demo");
    await h.ticks(2);
    exitOld(h);
    await h.ticks(2);
    expect(h.typed).toHaveLength(1);
    h.advance(121_000);
    await h.ticks(1);
    expect(h.r.state("demo")).toMatchObject({ phase: "failed", error: expect.stringContaining("no new captain session") });
    expect(h.hold.held("demo")).toBe(true);
    h.advance(24 * 3600_000);
    expect(h.hold.held("demo")).toBe(true); // never lapses
    expect(h.notices).toHaveLength(1);
    expect(h.notices[0]).toMatch(/failed.*stay held/);

    expect(h.r.request("demo").status).toBe("queued");
    await h.ticks(1); // old session already over → no stop command
    await h.ticks(2); // socket released → relaunch
    expect(h.sent).toEqual(["/exit"]); // not sent a second time
    expect(h.typed).toHaveLength(2);
    newUp(h);
    await h.ticks(1);
    expect(h.hold.held("demo")).toBe(false);
  });

  it("failure: building the launch line fails → restart-failed, hold stays", async () => {
    const h = harness({ launchLine: async () => { throw new Error("boom"); } });
    h.r.request("demo");
    await h.ticks(2);
    exitOld(h);
    await h.ticks(2);
    expect(h.r.state("demo")).toMatchObject({ phase: "failed", error: expect.stringContaining("boom") });
    expect(h.hold.held("demo")).toBe(true);
  });

  it("a captain that already exited (crash) is relaunched without a stop step", async () => {
    const h = harness();
    h.set(session({ activity: "gone" }));
    h.alive.delete(100);
    h.live.delete(OLD_SOCK);
    h.r.request("demo");
    await h.ticks(3);
    expect(h.sent).toEqual([]);
    expect(h.typed).toHaveLength(1);
  });

  it("re-run after /clear (same pid, new session id) never types the launch line while that pid is alive", async () => {
    const h = harness();
    h.r.request("demo");
    await h.ticks(2); // /exit sent to session "old"
    h.advance(21_000);
    await h.ticks(1); // SIGTERM
    h.advance(11_000);
    await h.ticks(1); // still alive → failed
    expect(h.r.state("demo")?.phase).toBe("failed");

    h.set(session({ sessionId: "cleared", activity: "idle" })); // /clear: pid 100 lives on under a new id
    h.r.request("demo");
    await h.ticks(4);
    expect(h.typed).toEqual([]);
    expect(h.sent).toEqual(["/exit", "/exit"]); // stopped again, through the idle check and send guard
    expect(h.r.state("demo")?.phase).toBe("stopping");
    await h.ticks(3);
    expect(h.typed).toEqual([]);

    h.set(session({ sessionId: "cleared", activity: "ended", endSeen: true }));
    await h.ticks(2);
    expect(h.typed).toEqual([]); // SessionEnd alone is not enough: the pid is still alive
    h.alive.delete(100);
    h.live.delete(OLD_SOCK);
    await h.ticks(2);
    expect(h.typed).toHaveLength(1);
  });

  it("the old pid alive at the last check before typing → nothing typed, back to stopping it", async () => {
    const h = harness();
    h.r.request("demo");
    await h.ticks(2);
    exitOld(h);
    await h.ticks(1); // → relaunching
    expect(h.r.state("demo")?.phase).toBe("relaunching");
    h.alive.add(100); // the probe was wrong: the process is still there
    await h.ticks(1);
    expect(h.typed).toEqual([]);
    expect(h.r.state("demo")?.phase).toBe("waiting-idle");
    expect(h.logs.some((l) => l.includes("pid 100 is still alive"))).toBe(true);
  });

  it("gives up when the captain never goes idle: nothing restarted, hold lifted, operator told", async () => {
    const h = harness({ screens: [BUSY] });
    h.r.request("demo", { timeoutMs: 60_000 });
    await h.ticks(1);
    h.advance(61_000);
    await h.ticks(1);
    expect(h.r.state("demo")).toBeUndefined();
    expect(h.hold.held("demo")).toBe(false);
    expect(h.notices[0]).toMatch(/gave up/);
  });

  it("--fresh: runs launch --fresh under the same hold, lifts once the new session is up", async () => {
    const h = harness();
    expect(h.r.request("demo", { fresh: true })).toEqual({ status: "queued", mode: "fresh" });
    await h.ticks(2);
    expect(h.host.launchFresh).toHaveBeenCalledWith("demo");
    expect(h.sent).toEqual([]);
    expect(h.hold.held("demo")).toBe(true);
    newUp(h);
    await h.ticks(1);
    expect(h.hold.held("demo")).toBe(false);
  });

  it("an agent with no stop adapter falls back to fresh, with a log line", async () => {
    const h = harness({ agent: "opencode" });
    const res = h.r.request("demo");
    expect(res).toMatchObject({ status: "queued", mode: "fresh" });
    expect(h.logs.some((l) => l.includes("no stop adapter for opencode"))).toBe(true);
    await h.ticks(3);
    expect(h.host.launchFresh).toHaveBeenCalled();
    expect(h.hold.held("demo")).toBe(false); // no native activity for opencode: up once launch succeeded
  });

  it("no tracked captain session → fresh fallback", () => {
    const h = harness();
    h.set(undefined);
    expect(h.r.request("demo")).toMatchObject({ mode: "fresh" });
  });
});

// #1246: idle from the module's session state.
describe("captain restart: module session state", () => {
  it("module waiting holds the restart; the screen is not read", async () => {
    const h = harness({ plugin: { moduleState: () => ({ session: { status: "waiting", waitingFor: "permission prompt" } }) } });
    h.r.request("demo");
    await h.ticks(6);
    expect(h.sent).toEqual([]);
    expect(h.r.state("demo")?.phase).toBe("waiting-idle");
    expect(h.logs.some((l) => l.includes("not idle: module:waiting:permission prompt"))).toBe(true);
  });
});

// #1246: the in-session module's input state defers the typed /exit; it never authorises it.
describe("captain restart: module input state", () => {
  const state = (input: string) => ({ moduleState: () => ({ input }) });
  it.each(["draft", "dialog"])("module reports %s: /exit not typed, idle polls reset", async (input) => {
    const h = harness({ plugin: state(input) });
    h.r.request("demo");
    await h.ticks(6);
    expect(h.sent).toEqual([]);
    expect(h.r.state("demo")?.phase).toBe("waiting-idle");
  });
  it("module reports empty: /exit still goes through the guarded send", async () => {
    const h = harness({ plugin: state("empty") });
    h.r.request("demo");
    await h.ticks(6);
    expect(h.sent).toEqual(["/exit"]);
  });
});

describe("titles after a restart", () => {
  it("the workspace and the slot's tab are renamed once the launch line is typed, and a refused rename does not fail the restart", async () => {
    const h = harness();
    const retitle = vi.fn(async () => { expect(h.typed).toHaveLength(1); throw new Error("cmux said no"); });
    h.host.retitle = retitle;
    h.r.request("demo");
    await h.ticks(4);
    expect(retitle).not.toHaveBeenCalled();
    exitOld(h);
    await h.ticks(2);
    expect(retitle).toHaveBeenCalledExactlyOnceWith("demo", SURFACE);
    newUp(h);
    await h.ticks(1);
    expect(h.r.state("demo")).toBeUndefined();
    expect(h.logs.join("\n")).toContain("old titles kept: cmux said no");
  });
});
