// #1317: an ordinary session becomes a captain without a task: what the daemon checks, and the restart in its own tab.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActivityTracker } from "../../session-activity.js";
import { sideSocketPath } from "../../session-delivery.js";
import { writeSideRecord } from "../../side-session.js";
import type { DaemonContext } from "../context.js";

vi.mock("../../daemon-config.js", async (orig) => ({ ...(await orig<object>()), loadConfigOrLastGood: () => ({ projects: { p: { path: "/w/p" }, q: { path: "/w/q" } }, defaults: {} }) }));
const { createRoleRestart } = await import("../planner.js");

const IDLE = "╭──╮\n│ > │\n╰──╯\n  ⏵⏵ accept edits on";
const PANE = { workspaceId: "ws", surfaceId: "sf" };

function setup() {
  const stateRoot = mkdtempSync(join(tmpdir(), "join-"));
  const activity = new ActivityTracker();
  const s = { alive: new Set([100]), live: new Set(["/old.sock"]), typed: [] as string[], notices: [] as string[], lines: [] as unknown[], fail: "", box: "empty" as "empty" | "draft", list: [{ sessionId: "S", agent: "claude", cwd: "/w/p", activity: "idle", socket: "/old.sock" }] as object[] };
  const ctx = {
    stateRoot, activity, log: () => {}, planner: { task: () => undefined, intoRoleDone: vi.fn() },
    plannerHost: { sessions: () => s.list, roleLaunchLine: vi.fn(), roleSocket: vi.fn(), joinLaunchLine: async (j: unknown) => { s.lines.push(j); if (s.fail) throw new Error(s.fail); return "claude --resume S"; } },
    captainRestartHost: {
      launchLine: async () => "never", typeLine: async (_p: unknown, l: string) => { s.typed.push(l); }, paneEnv: async () => undefined, launchFresh: async () => { throw new Error("never"); },
      captainSocket: () => "never", inputState: async () => s.box, socketLive: async (p: string) => s.live.has(p), processAlive: (pid: number) => s.alive.has(pid),
    },
  } as unknown as DaemonContext;
  const kill = vi.spyOn(process, "kill").mockImplementation((pid) => { s.alive.delete(pid as number); s.live.clear(); return true; });
  const restart = createRoleRestart(ctx, { readPaneScreen: async () => IDLE, send: vi.fn() } as never, async (_p, t) => { s.notices.push(t); });
  const file = (pid: number, at: number) => activity.applyFile({ kind: "file", at, agent: "claude", sessionId: "S", pid, procStart: `start-${pid}`, activity: "idle" });
  const ticks = async (n: number) => { for (let i = 0; i < n; i++) await restart.tick(); };
  return { ctx, s, restart, kill, file, ticks, stateRoot, join: (o: object = {}, project = "p") => ctx.joinSession!(project, { sessionId: "S", name: "ideas", pane: PANE, ...o }) };
}
beforeEach(() => { vi.restoreAllMocks(); });

it("restarts it in its own tab, with its conversation, and never asks the task records", async () => {
  const x = setup();
  expect(x.join()).toEqual({ name: "ideas" });
  x.file(100, Date.now() + 1000);
  await x.ticks(8);
  expect(x.kill).toHaveBeenCalledWith(100, "SIGTERM");
  expect(x.s.typed).toEqual(["claude --resume S"]);
  expect(x.s.lines).toEqual([{ project: "p", name: "ideas", sessionId: "S", cwd: "/w/p", pane: PANE, socket: "/old.sock" }]);
  // Up only when it is a new process that listens where a captain of that name does.
  x.file(200, Date.now() + 2000);
  await x.ticks(2);
  expect(x.restart.state("side:p/ideas")?.phase).toBe("relaunching");
  x.s.live.add(sideSocketPath("p", "ideas"));
  await x.ticks(1);
  expect(x.restart.state("side:p/ideas")).toBeUndefined();
  expect(x.s.notices).toEqual([]);
  expect((x.ctx.planner as unknown as { intoRoleDone: unknown }).intoRoleDone).not.toHaveBeenCalled();
});

it("does not restart over text that was typed and not sent", async () => {
  const x = setup();
  x.s.box = "draft";
  x.join();
  x.file(100, Date.now() + 1000);
  await x.ticks(8);
  expect([x.kill.mock.calls, x.s.typed]).toEqual([[], []]);
  x.s.box = "empty";
  await x.ticks(8);
  expect(x.s.typed).toHaveLength(1);
});

it("a restart that failed says how to get the conversation back, and the session can join again", async () => {
  const x = setup();
  x.s.fail = "disk full";
  x.join();
  x.file(100, Date.now() + 1000);
  await x.ticks(8);
  expect(x.s.notices.join()).toMatch(/"ideas" did not become a captain of p: .*disk full.*claude --resume S/);
  x.s.fail = "";
  expect(x.join()).toEqual({ name: "ideas" });
});

describe("refuses", () => {
  it("a session that does not run, runs elsewhere, or is a captain already", () => {
    const x = setup();
    expect(() => x.join({ sessionId: "none" })).toThrow(/no running session none/);
    expect(() => x.join({}, "q")).toThrow(/runs in \/w\/p, outside q/);
    expect(() => x.join({}, "zzz")).toThrow(/not found/);
    x.s.list = [{ sessionId: "S", agent: "claude", cwd: "/w/p", activity: "idle", openCaptain: true }];
    expect(() => x.join()).toThrow(/a captain already/);
    expect(x.restart.state("side:p/ideas")).toBeUndefined();
  });
  it("a name in use, by an open session or by one that is just joining; asking twice is one join", () => {
    const x = setup();
    writeSideRecord(x.stateRoot, { name: "taken", project: "p", role: "research", topic: "", agent: "claude", cwd: "/w/p", state: "open", createdAt: "", lastActiveAt: "" });
    expect(() => x.join({ name: "taken" })).toThrow(/pick another name/);
    x.join();
    expect(x.join({ name: "other" })).toEqual({ name: "ideas" });
    x.s.list.push({ sessionId: "T", agent: "claude", cwd: "/w/p", activity: "idle" });
    expect(() => x.join({ sessionId: "T" })).toThrow(/just becoming 'ideas'/);
  });
});
