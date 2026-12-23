// #1196: the thread commands' pane branches and their P3 fallbacks.
import { describe, it, expect, vi, beforeEach } from "vitest";

const core = vi.hoisted(() => ({
  openThread: vi.fn(), readThread: vi.fn(), parkThread: vi.fn(), closeThread: vi.fn(),
}));
vi.mock("@squadrant/core", async (orig) => ({ ...(await orig<typeof import("@squadrant/core")>()), ...core }));
vi.mock("@squadrant/workspaces", async (orig) => ({
  ...(await orig<typeof import("@squadrant/workspaces")>()),
  resolveCaptainWorkspace: vi.fn(async () => { throw new Error("no captain"); }),
}));

import { runThreadOpen, runThreadPark, runThreadClose, formatOpened, formatThreadLine } from "../thread.js";
import type { ThreadDeps, ThreadRecord } from "@squadrant/core";

const TIMED_OUT = "control plane unavailable: request timed out";
const UNREACHABLE = "control plane unavailable: cannot reach squadrantd socket";
const paneRec = { id: "t1", project: "p", topic: "x", crews: [], state: "open", agent: "claude", mode: "fork", surface: "pane", agentId: "a1",
  forkedAt: "", lastActiveAt: "", decisions: [] } as ThreadRecord;
const tabRec = { ...paneRec, surface: undefined, agentId: undefined } as ThreadRecord;
const deps = (agent = "claude", captainSessionId: string | null = "s1") => ({ agent, captainSessionId }) as unknown as ThreadDeps;
const DECISION = JSON.stringify({ question: "q", decision: "d" });

beforeEach(() => {
  Object.values(core).forEach((f) => f.mockReset());
  core.openThread.mockResolvedValue({ thread: tabRec });
  core.parkThread.mockResolvedValue({ thread: paneRec, seq: 9 });
  core.closeThread.mockResolvedValue(paneRec);
});

describe("runThreadOpen", () => {
  it("claude with a captain session: daemon opened it in a pane, no tab", async () => {
    const call = vi.fn(async () => ({ opened: true, thread: paneRec }));
    expect((await runThreadOpen("p", " x ", ["c"], { deps: deps(), call })).thread).toBe(paneRec);
    expect(call).toHaveBeenCalledWith({ kind: "plugin-thread-open", project: "p", topic: "x", crews: ["c"], captainSessionId: "s1" }, expect.anything());
    expect(core.openThread).not.toHaveBeenCalled();
  });
  it("opened but not drawn (placed:false): the output says how to show it", async () => {
    const call = vi.fn(async () => ({ opened: true, thread: paneRec, placed: false }));
    const r = await runThreadOpen("p", "x", [], { deps: deps(), call });
    expect(r.thread).toBe(paneRec);
    expect(r.note).toMatch(/opened, but not drawn: press its button in the band above the prompt, or widen the terminal/);
    const placed = await runThreadOpen("p", "x", [], { deps: deps(), call: async () => ({ opened: true, thread: paneRec, placed: true }) });
    expect(placed.note).toBeUndefined();
  });
  it("opened:false falls back to the tab path", async () => {
    const call = vi.fn(async () => ({ opened: false, why: "not-answering" }));
    expect((await runThreadOpen("p", "x", [], { deps: deps(), call })).thread).toBe(tabRec);
    expect(core.openThread).toHaveBeenCalledTimes(1);
  });
  it("unreachable daemon falls back to the tab path", async () => {
    const call = vi.fn(async () => { throw new Error(UNREACHABLE); });
    await runThreadOpen("p", "x", [], { deps: deps(), call });
    expect(core.openThread).toHaveBeenCalledTimes(1);
  });
  it("unknown reply or lost reply throws and never opens a tab", async () => {
    await expect(runThreadOpen("p", "x", [], { deps: deps(), call: async () => ({ opened: "unknown" }) })).rejects.toThrow("Thread open unconfirmed — check 'squadrant thread list p'; nothing was opened as a tab.");
    await expect(runThreadOpen("p", "x", [], { deps: deps(), call: async () => { throw new Error(TIMED_OUT); } })).rejects.toThrow(/unconfirmed/);
    expect(core.openThread).not.toHaveBeenCalled();
  });
  it("other agents, or no captain session id: no RPC at all", async () => {
    const call = vi.fn();
    await runThreadOpen("p", "x", [], { deps: deps("codex"), call });
    await runThreadOpen("p", "x", [], { deps: deps("claude", null), call });
    expect(call).not.toHaveBeenCalled();
    expect(core.openThread).toHaveBeenCalledTimes(2);
  });
});

describe("runThreadPark: park request on a pane thread that is not open", () => {
  it("fails like the tab path, without asking the module", async () => {
    core.readThread.mockReturnValue({ ...paneRec, state: "parked" });
    const call = vi.fn(async () => ({ picked: true }));
    await expect(runThreadPark("p", "t1", undefined, { call })).rejects.toThrow("Thread 't1' is parked; cannot move to parked.");
    expect(call).not.toHaveBeenCalled();
  });
  it("an open pane thread still asks the module", async () => {
    core.readThread.mockReturnValue(paneRec);
    const call = vi.fn(async () => ({ picked: true }));
    expect(await runThreadPark("p", "t1", undefined, { call })).toContain("Asked thread 't1'");
    expect(call).toHaveBeenCalledTimes(1);
  });
});

describe("runThreadPark", () => {
  it("decision on a pane record goes through the daemon", async () => {
    core.readThread.mockReturnValue(paneRec);
    const call = vi.fn(async () => ({ parked: true, seq: 4 }));
    expect(await runThreadPark("p", "t1", DECISION, { call })).toContain("seq=4");
    expect(core.parkThread).not.toHaveBeenCalled();
  });
  it("a refusal throws with its reason and does not park directly", async () => {
    core.readThread.mockReturnValue(paneRec);
    await expect(runThreadPark("p", "t1", DECISION, { call: async () => ({ parked: false, reason: "not open" }) })).rejects.toThrow("not open");
    expect(core.parkThread).not.toHaveBeenCalled();
  });
  it("a daemon error reply throws unconfirmed and does not park directly", async () => {
    core.readThread.mockReturnValue(paneRec);
    await expect(runThreadPark("p", "t1", DECISION, { call: async () => { throw new Error("boom"); } })).rejects.toThrow(/unconfirmed/);
    expect(core.parkThread).not.toHaveBeenCalled();
  });
  it("unreachable daemon parks directly and warns that the pane stays open", async () => {
    core.readThread.mockReturnValue(paneRec);
    const out = await runThreadPark("p", "t1", DECISION, { call: async () => { throw new Error(UNREACHABLE); } });
    expect(out).toContain("seq=9");
    expect(out).toContain("stays open in the pane until the captain restarts or you run /park");
    expect(core.parkThread).toHaveBeenCalledTimes(1);
  });
  it("lost reply throws unconfirmed and does not park directly", async () => {
    core.readThread.mockReturnValue(paneRec);
    await expect(runThreadPark("p", "t1", DECISION, { call: async () => { throw new Error(TIMED_OUT); } })).rejects.toThrow(/unconfirmed/);
    expect(core.parkThread).not.toHaveBeenCalled();
  });
  it("a tab record with a decision never calls the daemon", async () => {
    core.readThread.mockReturnValue(tabRec);
    const call = vi.fn();
    await runThreadPark("p", "t1", DECISION, { call });
    expect(call).not.toHaveBeenCalled();
    expect(core.parkThread).toHaveBeenCalledTimes(1);
  });
  it("no decision on a pane record offers thread.park; picked", async () => {
    core.readThread.mockReturnValue(paneRec);
    const call = vi.fn(async () => ({ picked: true }));
    expect(await runThreadPark("p", "t1", undefined, { call })).toContain("Asked thread 't1'");
    expect(call).toHaveBeenCalledWith({ kind: "plugin-thread-park-request", project: "p", id: "t1" }, expect.anything());
  });
  it("no decision on a pane record, not picked: tells the operator to use /park", async () => {
    core.readThread.mockReturnValue(paneRec);
    await expect(runThreadPark("p", "t1", undefined, { call: async () => ({ picked: false, why: "not-answering" }) })).rejects.toThrow("the module is not answering; park from the pane with /park");
  });
});

describe("runThreadClose", () => {
  it("pane record closes through the daemon", async () => {
    core.readThread.mockReturnValue(paneRec);
    await runThreadClose("p", "t1", { call: async () => ({ id: "t1" }) });
    expect(core.closeThread).not.toHaveBeenCalled();
  });
  it("pane record, unreachable daemon: closes directly", async () => {
    core.readThread.mockReturnValue(paneRec);
    await runThreadClose("p", "t1", { call: async () => { throw new Error(UNREACHABLE); } });
    expect(core.closeThread).toHaveBeenCalledTimes(1);
  });
  it("pane record, lost reply: throws, no direct close", async () => {
    core.readThread.mockReturnValue(paneRec);
    await expect(runThreadClose("p", "t1", { call: async () => { throw new Error(TIMED_OUT); } })).rejects.toThrow(/unconfirmed/);
    expect(core.closeThread).not.toHaveBeenCalled();
  });
  it("returns the confirmation line the close action prints", async () => {
    core.readThread.mockReturnValue(paneRec);
    expect(await runThreadClose("p", "t1", { call: async () => ({ id: "t1" }) })).toBe("✔ Thread 't1' closed.");
  });
  it("pane record, a daemon error reply: throws, no direct close", async () => {
    core.readThread.mockReturnValue(paneRec);
    await expect(runThreadClose("p", "t1", { call: async () => { throw new Error("boom"); } })).rejects.toThrow(/unconfirmed/);
    expect(core.closeThread).not.toHaveBeenCalled();
  });
  it("tab record: direct close, no daemon call", async () => {
    core.readThread.mockReturnValue(tabRec);
    const call = vi.fn();
    await runThreadClose("p", "t1", { call });
    expect(call).not.toHaveBeenCalled();
    expect(core.closeThread).toHaveBeenCalledTimes(1);
  });
});

describe("display", () => {
  it("opened line says pane for a pane thread; list marks it", () => {
    expect(formatOpened("p", paneRec).head).toContain("in a pane");
    expect(formatOpened("p", tabRec).head).toContain("in tab");
    expect(formatThreadLine(paneRec)).toContain("[pane]");
    expect(formatThreadLine(tabRec)).not.toContain("[pane]");
    // A placeholder (the daemon reserved it, the module has not reported a fork yet, or the outcome is unknown).
    expect(formatThreadLine({ ...paneRec, agentId: undefined })).toContain("[pane, opening]");
  });
});
