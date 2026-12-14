// Stale/false crew alerts: #997 (blocked re-nudge for a terminal task), #1112 (CREW TIMEOUT
// cancels a live crew), #961 (stale pendingMonitor/pendingTool → false CREW STALLED).
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDaemon } from "../daemon/reduce.js";
import { createStore } from "../store.js";
import { reduce } from "../state-machine.js";
import { evaluateStall, MONITOR_STALL_BUDGET_MS } from "../watchdog.js";
import { coalesceBacklog } from "../daemon/backlog-coalesce.js";
import type { MailboxEntry } from "../mailbox.js";
import type { ControlEvent, TaskRecord, TaskState } from "@squadrant/shared";

const MIN = 60_000;
const HOUR = 60 * MIN;

function rec(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id, project: "p", provider: "claude", mode: "interactive",
    state: "working", task: "t", createdAt: 1, lastHeartbeat: 1,
    lastEvent: "", heartbeatBudgetMs: 24 * HOUR,
    attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
    ...overrides,
  };
}

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "stale-alerts-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

type Call = { message: string; event: ControlEvent; record: TaskRecord };

describe("#997 blocked re-nudge never targets a terminal task", () => {
  for (const state of ["cancelled", "done", "failed"] as const) {
    it(`a ${state} task that still carries its question generates no reminder`, async () => {
      const store = createStore(dir);
      store.put(rec("t", { state, question: "Do you want to proceed?", lastHeartbeat: 0 }));
      const calls: Call[] = [];
      const d = createDaemon({ store, now: () => 2 * HOUR, blockedRenudgeMs: 30 * MIN, notify: async (a) => { calls.push(a); } });
      await d.sweep();
      expect(calls.filter((c) => /REMINDER/.test(c.message))).toEqual([]);
    });
  }

  it("a daemon restart does not send a second reminder for the same blocked episode", async () => {
    const store = createStore(dir);
    store.put(rec("t", { state: "blocked", question: "Do you want to proceed?", lastHeartbeat: 0 }));
    const calls: Call[] = [];
    const notify = async (a: Call) => { calls.push(a); };
    await createDaemon({ store, now: () => 31 * MIN, blockedRenudgeMs: 30 * MIN, notify }).sweep();
    expect(calls).toHaveLength(1);
    // A new daemon instance over the same store (restart) — same question, same episode.
    await createDaemon({ store: createStore(dir), now: () => 2 * 24 * HOUR, blockedRenudgeMs: 30 * MIN, notify }).sweep();
    expect(calls).toHaveLength(1);
  });

  it("a new blocked episode after the restart is reminded again", async () => {
    const store = createStore(dir);
    store.put(rec("t", { state: "blocked", question: "q?", lastHeartbeat: 0 }));
    const calls: Call[] = [];
    const clock = { t: 31 * MIN };
    const d = createDaemon({ store, now: () => clock.t, blockedRenudgeMs: 30 * MIN, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t" } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.blocked", id: "t", reason: "x", question: "q?" } });
    clock.t += 31 * MIN;
    await createDaemon({ store: createStore(dir), now: () => clock.t, blockedRenudgeMs: 30 * MIN, notify: async (a) => { calls.push(a); } }).sweep();
    expect(calls.filter((c) => /REMINDER/.test(c.message))).toHaveLength(2);
  });

  function entry(seq: number, kind: string, payload: Record<string, unknown>, message: string): MailboxEntry {
    return { seq, ts: new Date(0).toISOString(), kind, taskId: "t", payload, message } as MailboxEntry;
  }
  const decide = (e: MailboxEntry, state: TaskState | undefined) =>
    coalesceBacklog([e], { now: 3 * 24 * HOUR, taskState: () => state })[0];

  for (const state of ["cancelled", "done", "failed"] as const) {
    it(`a queued reminder for a task now ${state} is dropped at delivery`, () => {
      const e = entry(1, "task.blocked", { reason: "renudge", question: "Do you want to proceed?" }, "CREW BLOCKED REMINDER [claude/kb · t]: still blocked ~4153min");
      expect(decide(e, state).action).toBe("skip");
    });
  }

  it("a queued reminder for a task that is still blocked is delivered", () => {
    const e = entry(1, "task.blocked", { reason: "renudge", question: "q?" }, "CREW BLOCKED REMINDER x");
    expect(decide(e, "blocked").action).toBe("deliver");
  });

  it("the original CREW BLOCKED (not a reminder) for a cancelled task is still delivered, annotated", () => {
    const e = entry(1, "task.blocked", { reason: "crew asked", question: "q?" }, "CREW BLOCKED x");
    const d = decide(e, "cancelled");
    expect(d.action).toBe("deliver");
    expect(d.entry.message).toMatch(/^\[task now cancelled\]/);
  });
});

describe("#1112 task-timeout never cancels a live crew (spec D11: CREW OVERTIME)", () => {
  const over = (o: Partial<TaskRecord> = {}) => rec("t", { name: "c1", createdAt: 0, workingStretchStartedAt: 0, lastHeartbeat: 9 * HOUR, firstTurnConfirmedAt: 1, ...o });

  for (const liveness of ["alive", "unknown"] as const) {
    it(`surface ${liveness}: notifies CREW OVERTIME, leaves the crew working, once per stretch even across a restart`, async () => {
      const store = createStore(dir);
      store.put(over());
      const calls: Call[] = [];
      const deps = { now: () => 9 * HOUR, taskTimeoutMs: 8 * HOUR, isSurfaceAlive: async () => liveness, notify: async (a: Call) => { calls.push(a); } };
      const d = createDaemon({ store, ...deps });
      await d.sweep();
      expect(calls).toHaveLength(1);
      expect(calls[0].event.type).toBe("task.overtime");
      expect(calls[0].message).toMatch(/CREW OVERTIME/);
      expect(calls[0].message).toMatch(/not cancelled/);
      expect(store.get("p", "t")?.state).toBe("working");
      await d.sweep();
      await createDaemon({ store: createStore(dir), ...deps }).sweep();
      expect(calls.map((c) => c.event.type)).toEqual(["task.overtime"]);
      // The crew can still finish: its done signal lands.
      const r = await d.handle({ kind: "event", project: "p", event: { type: "task.done", id: "t", resultRef: "" } });
      expect((r as TaskRecord).state).toBe("done");
    });
  }

  it("a new working stretch past the ceiling notifies again", async () => {
    const store = createStore(dir);
    store.put(over());
    const calls: Call[] = [];
    const clock = { t: 9 * HOUR };
    const d = createDaemon({ store, now: () => clock.t, taskTimeoutMs: 8 * HOUR, isSurfaceAlive: async () => "alive", notify: async (a) => { calls.push(a); } });
    await d.sweep();
    await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t" } });
    clock.t += 9 * HOUR;
    await d.sweep();
    expect(calls.filter((c) => c.event.type === "task.overtime")).toHaveLength(2);
  });

  it("a crew whose surface is provably gone is still cancelled silently (#457)", async () => {
    const store = createStore(dir);
    store.put(over());
    const calls: Call[] = [];
    await createDaemon({ store, now: () => 9 * HOUR, taskTimeoutMs: 8 * HOUR, isSurfaceAlive: async () => "gone", notify: async (a) => { calls.push(a); } }).sweep();
    expect(store.get("p", "t")?.state).toBe("cancelled");
    expect(calls).toEqual([]);
  });

  it("a headless task past the ceiling is still cancelled with CREW TIMEOUT", async () => {
    const store = createStore(dir);
    store.put(over({ mode: "headless", heartbeatBudgetMs: 24 * HOUR }));
    const calls: Call[] = [];
    await createDaemon({ store, now: () => 9 * HOUR, taskTimeoutMs: 8 * HOUR, notify: async (a) => { calls.push(a); } }).sweep();
    expect(store.get("p", "t")?.state).toBe("cancelled");
    expect(calls.map((c) => c.event.type)).toEqual(["task.timeout"]);
  });
});

describe("#961 stale pendingMonitor / pendingTool", () => {
  const marked = (o: Partial<TaskRecord> = {}) => rec("t", { pendingTool: { name: "mcp__squadrant__crew_signal_done", since: 5 }, pendingMonitor: { since: 5 }, ...o });

  for (const ev of [
    { type: "task.done", id: "t", resultRef: "" },
    { type: "task.failed", id: "t", error: "x" },
    { type: "task.cancelled", id: "t" },
    { type: "task.session.ended", id: "t" },
  ] as ControlEvent[]) {
    it(`${ev.type} clears both markers`, () => {
      const out = reduce(marked(), ev, 10);
      expect(out.pendingTool).toBeUndefined();
      expect(out.pendingMonitor).toBeUndefined();
    });
  }

  it("task.reopened clears both markers", () => {
    const out = reduce(marked({ state: "done" }), { type: "task.reopened", id: "t" } as ControlEvent, 10);
    expect(out.pendingTool).toBeUndefined();
    expect(out.pendingMonitor).toBeUndefined();
  });

  it("a Monitor past its longest possible timeout is over: marker cleared, not stalled", () => {
    const out = evaluateStall(rec("t", { pendingMonitor: { since: 0 } }), MONITOR_STALL_BUDGET_MS + MIN);
    expect(out?.state).toBe("working");
    expect(out?.pendingMonitor).toBeUndefined();
  });

  it("a Monitor expiry after a vetoed turn-end recovers the crew to awaiting-input", () => {
    const out = evaluateStall(rec("t", { pendingMonitor: { since: 0 }, lastEvent: "task.turn.completed" }), MONITOR_STALL_BUDGET_MS + MIN);
    expect(out?.state).toBe("awaiting-input");
    expect(out?.pendingMonitor).toBeUndefined();
  });

  it("sweep: an expired Monitor raises no CREW STALLED, and a later progress event does not re-stall", async () => {
    const store = createStore(dir);
    const t0 = 10 * HOUR;
    store.put(rec("t", { name: "c1", pendingMonitor: { since: t0 - 62 * MIN }, lastHeartbeat: t0 - 62 * MIN, firstTurnConfirmedAt: 1, workingStretchStartedAt: t0 - 62 * MIN }));
    const calls: Call[] = [];
    const clock = { t: t0 };
    const d = createDaemon({ store, now: () => clock.t, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(store.get("p", "t")?.pendingMonitor).toBeUndefined();
    expect(store.get("p", "t")?.state).toBe("working");
    await d.handle({ kind: "event", project: "p", event: { type: "task.progress", id: "t", note: "posttooluse" } });
    clock.t += 30_000;
    await d.sweep();
    expect(calls.filter((c) => c.event.type === "task.stalled")).toEqual([]);
  });
});
