import { describe, it, expect, vi, afterEach } from "vitest";
import { CodexInteractiveDriver, shouldReattachCodex } from "../driver.js";
import { EventEmitter } from "node:events";

vi.mock("../config.js", () => ({ resolveCodexModel: vi.fn() }));
import { resolveCodexModel } from "../config.js";
const resolveCodexModelMock = vi.mocked(resolveCodexModel);
afterEach(() => vi.resetAllMocks());

describe("shouldReattachCodex (boot reattach guard — anti-MCP-storm)", () => {
  const NOW = 1_000_000;
  const STALE = 10 * 60_000;
  const base = (over: any = {}) => ({
    id: "t", project: "p", provider: "codex", mode: "interactive",
    state: "awaiting-input", task: "x", createdAt: 0, lastHeartbeat: NOW,
    lastEvent: "", heartbeatBudgetMs: 1000,
    attempts: [{ attemptId: "a", startedAt: 0, lastHeartbeatAt: NOW, resumeRef: "TH-1" }],
    ...over,
  });

  it("reattaches a fresh, non-terminal codex task with a resumeRef", () => {
    expect(shouldReattachCodex(base() as any, NOW, STALE)).toBe(true);
  });
  it("skips terminal tasks (done/failed/cancelled — incl. crews closed via codex-close)", () => {
    for (const state of ["done", "failed", "cancelled"]) {
      expect(shouldReattachCodex(base({ state }) as any, NOW, STALE)).toBe(false);
    }
  });
  it("skips STALE tasks (dead crew — no heartbeat within the window) → no MCP storm", () => {
    const stale = base({ attempts: [{ attemptId: "a", startedAt: 0, lastHeartbeatAt: NOW - STALE - 1, resumeRef: "TH-1" }] });
    expect(shouldReattachCodex(stale as any, NOW, STALE)).toBe(false);
  });
  it("skips tasks without a resumeRef", () => {
    const noref = base({ attempts: [{ attemptId: "a", startedAt: 0, lastHeartbeatAt: NOW }] });
    expect(shouldReattachCodex(noref as any, NOW, STALE)).toBe(false);
  });
  it("skips non-codex / non-interactive tasks", () => {
    expect(shouldReattachCodex(base({ provider: "claude" }) as any, NOW, STALE)).toBe(false);
    expect(shouldReattachCodex(base({ mode: "headless" }) as any, NOW, STALE)).toBe(false);
  });
});

function fakeClient() {
  const ee = new EventEmitter() as any;
  ee.initialize = vi.fn().mockResolvedValue({});
  ee.startThread = vi.fn().mockResolvedValue({ threadId: "TH-1" });
  ee.resumeThread = vi.fn().mockResolvedValue({});
  ee.archiveThread = vi.fn().mockResolvedValue({});
  ee.sendTurn = vi.fn().mockResolvedValue({ turnId: "T1" });
  ee.steerTurn = vi.fn().mockResolvedValue({});
  ee.interruptTurn = vi.fn().mockResolvedValue({});
  ee.respondToServerRequest = vi.fn();
  ee.start = vi.fn();
  ee.kill = vi.fn();
  return ee;
}

describe("CodexInteractiveDriver.dispatch", () => {
  it("ensures handshake, starts a thread, emits task.session + task.started", async () => {
    resolveCodexModelMock.mockResolvedValue(undefined);
    const client = fakeClient();
    const events: any[] = [];
    const drv = new CodexInteractiveDriver({
      makeClient: () => client,
      emit: (ev) => events.push(ev),
    });
    await drv.dispatch({
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work",
    } as any);
    expect(client.initialize).toHaveBeenCalledTimes(1);
    expect(client.startThread).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/tmp/work", sandbox: "danger-full-access" }),
    );
    expect(events).toEqual([
      { type: "task.session", id: "t1", resumeRef: "TH-1" },
      { type: "task.started", id: "t1" },
    ]);
  });

  it("resolves model from codex config when rec.model is undefined (fixes ChatGPT 400)", async () => {
    resolveCodexModelMock.mockResolvedValue("gpt-5.5");
    const client = fakeClient();
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {} });
    await drv.dispatch({
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work",
    } as any);
    expect(client.startThread).toHaveBeenCalledWith(
      expect.objectContaining({ model: "gpt-5.5" }),
    );
  });

  it("uses rec.model directly when explicitly set (crew-role model override)", async () => {
    resolveCodexModelMock.mockResolvedValue("gpt-5.5");
    const client = fakeClient();
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {} });
    await drv.dispatch({
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work", model: "o4-mini",
    } as any);
    expect(client.startThread).toHaveBeenCalledWith(
      expect.objectContaining({ model: "o4-mini" }),
    );
    // Config resolution not needed when rec.model is already set
    expect(resolveCodexModelMock).not.toHaveBeenCalled();
  });

  it("runs codex crews with danger-full-access (parity with unsandboxed claude/opencode) so `squadrant crew signal` reaches the daemon socket", async () => {
    const client = fakeClient();
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {} });
    await drv.dispatch({
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work",
    } as any);
    const params = client.startThread.mock.calls[0][0];
    expect(params.sandbox).toBe("danger-full-access");
    // approvalPolicy is independent of the sandbox axis — still gates when set.
    expect(params.approvalPolicy).toBe("never");
  });

  it("close() archives the thread and clears the task↔thread maps (crew-close teardown)", async () => {
    const client = fakeClient();
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {} });
    await drv.dispatch({
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work",
    } as any);
    await drv.close("t1");
    expect(client.archiveThread).toHaveBeenCalledWith("TH-1");
    // maps cleared → a later say() can't find the thread
    await expect(drv.say("t1", "hi")).rejects.toThrow(/no thread/);
  });

  it("close() is a no-op for an unknown task (idempotent)", async () => {
    const client = fakeClient();
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {} });
    await drv.close("nope");
    expect(client.archiveThread).not.toHaveBeenCalled();
  });

  it("injects task id, project, and the explicit-flag signal command into developerInstructions", async () => {
    const client = fakeClient();
    const drv = new CodexInteractiveDriver({
      makeClient: () => client,
      emit: () => {},
    });
    await drv.dispatch({
      id: "task-42", project: "demo", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work", roleInstructions: "ROLE BODY",
    } as any);
    const dev = client.startThread.mock.calls[0][0].developerInstructions as string;
    expect(dev).toContain("ROLE BODY");
    expect(dev).toContain("task-42");
    expect(dev).toContain("demo");
    expect(dev).toContain("squadrant crew signal done --task-id task-42 --project demo");
    expect(dev).toContain("`crew_signal_done` MCP tool");
    expect(dev).toContain("task_id task-42, project demo");
  });

  it("routes serverRequest with no threadId to the sole active task", async () => {
    const client = fakeClient();
    const events: any[] = [];
    const drv = new CodexInteractiveDriver({
      makeClient: () => client,
      emit: (ev) => events.push(ev),
    });
    await drv.dispatch({
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work",
    } as any);
    client.emit("serverRequest", {
      id: 42,
      method: "applyPatchApproval",
      params: { question: "ok?" },
    });
    const approval = events.find((e) => e.type === "task.approval.requested");
    expect(approval).toBeDefined();
    expect(approval).toMatchObject({ id: "t1", kind: "applyPatchApproval" });
  });

  it("drops serverRequest with no threadId when multiple tasks are active", async () => {
    const client = fakeClient();
    let n = 0;
    client.startThread = vi.fn().mockImplementation(async () => ({ threadId: `TH-${++n}` }));
    const events: any[] = [];
    const drv = new CodexInteractiveDriver({
      makeClient: () => client,
      emit: (ev) => events.push(ev),
    });
    await drv.dispatch({
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work",
    } as any);
    await drv.dispatch({
      id: "t2", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "y", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a2", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work",
    } as any);
    const before = events.length;
    const writeSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    client.emit("serverRequest", {
      id: 99,
      method: "applyPatchApproval",
      params: { question: "ok?" },
    });
    writeSpy.mockRestore();
    expect(events.slice(before).some((e) => e.type === "task.approval.requested")).toBe(false);
    expect(events.slice(before).some((e) => e.type === "task.input.requested")).toBe(false);
  });

  describe("answer", () => {
    function dispatchedDriver() {
      const client = fakeClient();
      const events: any[] = [];
      const drv = new CodexInteractiveDriver({
        makeClient: () => client,
        emit: (ev) => events.push(ev),
      });
      const task = {
        id: "t1", project: "p", provider: "codex", mode: "interactive",
        state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
        lastEvent: "", heartbeatBudgetMs: 1000,
        attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
        cwd: "/tmp/work",
      } as any;
      return { client, drv, task, events };
    }

    const asked = (events: any[]): number => events.filter((e) => e.requestId !== undefined).at(-1).requestId;

    it("refuses the answer to a request of an earlier daemon, though codex numbers the new one the same (t127)", async () => {
      const daemonWithAQuestion = async () => {
        await new Promise((r) => setTimeout(r, 5)); // a restart takes time
        const d = dispatchedDriver();
        await d.drv.dispatch(d.task);
        d.client.emit("serverRequest", { id: 0, method: "execCommandApproval", params: { question: "run?" } });
        return d;
      };
      const before = await daemonWithAQuestion();
      const after = await daemonWithAQuestion();
      await expect(after.drv.answer("t1", { decision: "approve" }, asked(before.events))).rejects.toThrow("no longer open");
      expect(after.client.respondToServerRequest).not.toHaveBeenCalled();
      await after.drv.answer("t1", { decision: "approve" }, asked(after.events));
      expect(after.client.respondToServerRequest).toHaveBeenCalledWith(0, { decision: "approved" });
    });

    it("forgets the open request when codex's helper process ends (t127)", async () => {
      const { client, drv, task, events } = dispatchedDriver();
      await drv.dispatch(task);
      client.emit("serverRequest", { id: 0, method: "execCommandApproval", params: { question: "run?" } });
      client.emit("closed");
      await expect(drv.answer("t1", { decision: "approve" }, asked(events))).rejects.toThrow("no longer open");
    });

    it("knows whether codex waits for an answer (t120)", async () => {
      const { client, drv, task, events } = dispatchedDriver();
      const ask = (id: number) => client.emit("serverRequest", { id, method: "item/commandExecution/requestApproval", params: { threadId: "TH-1" } });
      const resolved = (requestId: number) => client.emit("notification", { method: "serverRequest/resolved", params: { threadId: "TH-1", requestId } });
      await drv.dispatch(task);
      expect(drv.asks("t1")).toBe(false);
      ask(0);
      expect(drv.asks("t1")).toBe(true);
      expect(drv.asks("t2")).toBe(false);
      await drv.answer("t1", { decision: "approve" }, asked(events));
      expect(drv.asks("t1")).toBe(false);
      // Codex confirms the answer late: the next question stays open.
      ask(1);
      resolved(0);
      expect(drv.asks("t1")).toBe(true);
      // The turn was interrupted: codex takes its question back.
      resolved(1);
      expect(drv.asks("t1")).toBe(false);
    });

    it("old protocol execCommandApproval: approve → approved, deny → denied", async () => {
      const { client, drv, task, events } = dispatchedDriver();
      await drv.dispatch(task);
      client.emit("serverRequest", { id: 10, method: "execCommandApproval", params: { question: "run?" } });
      await drv.answer("t1", { text: "yes", decision: "approve" }, asked(events));
      expect(client.respondToServerRequest).toHaveBeenCalledWith(10, { decision: "approved" });

      client.emit("serverRequest", { id: 11, method: "execCommandApproval", params: { question: "run?" } });
      await drv.answer("t1", { text: "no", decision: "deny" }, asked(events));
      expect(client.respondToServerRequest).toHaveBeenCalledWith(11, { decision: "denied" });
    });

    it("old protocol applyPatchApproval: approve → approved, deny → denied", async () => {
      const { client, drv, task, events } = dispatchedDriver();
      await drv.dispatch(task);
      client.emit("serverRequest", { id: 20, method: "applyPatchApproval", params: { question: "patch?" } });
      await drv.answer("t1", { text: "ok", decision: "approve" }, asked(events));
      expect(client.respondToServerRequest).toHaveBeenCalledWith(20, { decision: "approved" });

      client.emit("serverRequest", { id: 21, method: "applyPatchApproval", params: { question: "patch?" } });
      await drv.answer("t1", { text: "no", decision: "deny" }, asked(events));
      expect(client.respondToServerRequest).toHaveBeenCalledWith(21, { decision: "denied" });
    });

    it("v2 commandExecution/requestApproval: approve → accept, deny → decline", async () => {
      const { client, drv, task, events } = dispatchedDriver();
      await drv.dispatch(task);
      client.emit("serverRequest", { id: 30, method: "item/commandExecution/requestApproval", params: { question: "run?" } });
      await drv.answer("t1", { text: "yes", decision: "approve" }, asked(events));
      expect(client.respondToServerRequest).toHaveBeenCalledWith(30, { decision: "accept" });

      client.emit("serverRequest", { id: 31, method: "item/commandExecution/requestApproval", params: { question: "run?" } });
      await drv.answer("t1", { text: "no", decision: "deny" }, asked(events));
      expect(client.respondToServerRequest).toHaveBeenCalledWith(31, { decision: "decline" });
    });

    it("v2 fileChange/requestApproval: approve → accept, deny → decline", async () => {
      const { client, drv, task, events } = dispatchedDriver();
      await drv.dispatch(task);
      client.emit("serverRequest", { id: 40, method: "item/fileChange/requestApproval", params: { question: "patch?" } });
      await drv.answer("t1", { text: "ok", decision: "approve" }, asked(events));
      expect(client.respondToServerRequest).toHaveBeenCalledWith(40, { decision: "accept" });

      client.emit("serverRequest", { id: 41, method: "item/fileChange/requestApproval", params: { question: "patch?" } });
      await drv.answer("t1", { text: "no", decision: "deny" }, asked(events));
      expect(client.respondToServerRequest).toHaveBeenCalledWith(41, { decision: "decline" });
    });

    it("passthrough: payload with no decision field is sent unchanged", async () => {
      const { client, drv, task, events } = dispatchedDriver();
      await drv.dispatch(task);
      client.emit("serverRequest", { id: 50, method: "item/tool/requestUserInput", params: { question: "enter value" } });
      await drv.answer("t1", { text: "hello" }, asked(events));
      expect(client.respondToServerRequest).toHaveBeenCalledWith(50, { text: "hello" });
    });

    it("throws when no pending server-request for task", async () => {
      const { client, drv, task, events } = dispatchedDriver();
      await drv.dispatch(task);
      await expect(drv.answer("t1", { text: "x" }, 1)).rejects.toThrow("no longer open");
    });
  });

  it("first-turn say() awaits an in-flight dispatch instead of dropping the turn (race #212)", async () => {
    resolveCodexModelMock.mockResolvedValue(undefined);
    const client = fakeClient();
    // startThread parks on a deferred promise to simulate the JSON-RPC
    // round-trip window during which the first-turn say() arrives — the exact
    // window where threadByTask is still empty.
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    client.startThread = vi.fn().mockImplementation(async () => {
      await gate;
      return { threadId: "TH-1" };
    });
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {} });
    const task = {
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work",
    } as any;

    const dispatchP = drv.dispatch(task);   // parks inside startThread
    const sayP = drv.say("t1", "hello");     // first turn arrives DURING the await window
    await Promise.resolve();                 // let say() reach its thread lookup
    release();                               // startThread resolves → thread mapped

    await expect(Promise.all([dispatchP, sayP])).resolves.toBeDefined();
    expect(client.sendTurn).toHaveBeenCalledWith("TH-1", "hello", undefined);
  });

  it("say() still rejects with 'no thread' when its dispatch failed (no thread ever mapped)", async () => {
    const client = fakeClient();
    client.startThread = vi.fn().mockRejectedValue(new Error("startThread boom"));
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {} });
    const task = {
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
      cwd: "/tmp/work",
    } as any;
    const dispatchP = drv.dispatch(task).catch(() => {});
    await expect(drv.say("t1", "hello")).rejects.toThrow(/no thread/);
    await dispatchP;
  });

  it("if initialize rejects, emits task.failed with a clear handshake error", async () => {
    const client = fakeClient();
    client.initialize = vi.fn().mockRejectedValue(new Error("Not initialized"));
    const events: any[] = [];
    const drv = new CodexInteractiveDriver({
      makeClient: () => client,
      emit: (ev) => events.push(ev),
    });
    await drv.dispatch({
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "x", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1 }],
    } as any).catch(() => {});
    expect(events.some((e) => e.type === "task.failed" && /handshake/i.test(e.error))).toBe(true);
  });
});

describe("CodexInteractiveDriver.say after a restart of the daemon (t115)", () => {
  const waiting = (state: string) => ({
    id: "t1", state, cwd: "/tmp/work",
    attempts: [{ attemptId: "a1", startedAt: 1, lastHeartbeatAt: 1, resumeRef: "TH-9" }],
  }) as any;

  it("attaches the thread of a crew that waited through it, then sends", async () => {
    const client = fakeClient();
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {}, record: () => waiting("review") });
    await drv.say("t1", "one more thing");
    // The same access it was started with, whatever the user's codex config says by now.
    expect(client.resumeThread).toHaveBeenCalledWith({ threadId: "TH-9", cwd: "/tmp/work", sandbox: "danger-full-access", approvalPolicy: "never" });
    expect(client.sendTurn).toHaveBeenCalledWith("TH-9", "one more thing", undefined);
  });

  it("attaches the thread once when the daemon and the tab want it at the same time (t121)", async () => {
    const client = fakeClient();
    let resumed!: () => void;
    client.resumeThread = vi.fn(() => new Promise<void>((done) => { resumed = done; }));
    const events: any[] = [];
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: (e) => events.push(e), record: () => waiting("review") });
    const boot = drv.reattach(waiting("review"));
    const said = [drv.say("t1", "one"), drv.say("t1", "two")];
    await vi.waitFor(() => expect(client.resumeThread).toHaveBeenCalled());
    resumed();
    await Promise.all([boot, ...said]);
    await drv.reattach(waiting("review"));
    expect(client.resumeThread).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ type: "task.reattached", id: "t1" }]);
    expect(client.sendTurn.mock.calls.map((c: unknown[]) => c[1])).toEqual(["one", "two"]);
  });

  it("tries again after an attach that failed", async () => {
    const client = fakeClient();
    client.resumeThread = vi.fn().mockRejectedValueOnce(new Error("no such thread")).mockResolvedValue({});
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {}, record: () => waiting("review") });
    await expect(drv.say("t1", "one")).rejects.toThrow("no such thread");
    await drv.say("t1", "one");
    expect(client.sendTurn).toHaveBeenCalledTimes(1);
  });

  it("starts codex again and attaches the thread when the helper process has ended (t125)", async () => {
    const clients = [fakeClient(), fakeClient()];
    let made = 0;
    const drv = new CodexInteractiveDriver({ makeClient: () => clients[made++], emit: () => {}, record: () => waiting("review") });
    await drv.say("t1", "one");
    clients[0].emit("closed");
    await drv.say("t1", "two");
    expect(clients[1].resumeThread).toHaveBeenCalledWith(expect.objectContaining({ threadId: "TH-9" }));
    expect(clients[1].sendTurn).toHaveBeenCalledWith("TH-9", "two", undefined);
  });

  it("leaves the thread of a finished task alone", async () => {
    const client = fakeClient();
    const drv = new CodexInteractiveDriver({ makeClient: () => client, emit: () => {}, record: () => waiting("cancelled") });
    await expect(drv.say("t1", "hello")).rejects.toThrow("no thread for task t1");
    expect(client.resumeThread).not.toHaveBeenCalled();
  });
});
