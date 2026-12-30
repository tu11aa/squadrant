// Stale/false crew alerts: #997 (a blocked reminder for a terminal task), #1112 (CREW TIMEOUT
// cancels a live crew), #961 (stale pendingMonitor/pendingTool → a false stall).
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

// The sweep sends no reminder any more; one from an older daemon can still be in a mailbox.
describe("#997 a queued blocked reminder never reaches the captain once it is moot", () => {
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

describe("#1112 task-timeout never cancels a live crew (spec D11)", () => {
  const over = (o: Partial<TaskRecord> = {}) => rec("t", { name: "c1", createdAt: 0, workingStretchStartedAt: 0, lastHeartbeat: 9 * HOUR, firstTurnConfirmedAt: 1, ...o });

  for (const liveness of ["alive", "unknown"] as const) {
    it(`surface ${liveness}: leaves the crew working and says nothing; its done signal still lands`, async () => {
      const store = createStore(dir);
      store.put(over());
      const calls: Call[] = [];
      const d = createDaemon({ store, now: () => 9 * HOUR, taskTimeoutMs: 8 * HOUR, isSurfaceAlive: async () => liveness, notify: async (a: Call) => { calls.push(a); } });
      await d.sweep();
      expect(calls).toEqual([]);
      expect(store.get("p", "t")?.state).toBe("working");
      const r = await d.handle({ kind: "event", project: "p", event: { type: "task.done", id: "t", resultRef: "" } });
      expect((r as TaskRecord).state).toBe("done");
    });
  }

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

  it("sweep: an expired Monitor does not stall the crew, and a later progress event does not re-stall", async () => {
    const store = createStore(dir);
    const t0 = 10 * HOUR;
    store.put(rec("t", { name: "c1", pendingMonitor: { since: t0 - 62 * MIN }, lastHeartbeat: t0 - 62 * MIN, firstTurnConfirmedAt: 1, workingStretchStartedAt: t0 - 62 * MIN }));
    const clock = { t: t0 };
    const d = createDaemon({ store, now: () => clock.t });
    await d.sweep();
    expect(store.get("p", "t")?.pendingMonitor).toBeUndefined();
    expect(store.get("p", "t")?.state).toBe("working");
    await d.handle({ kind: "event", project: "p", event: { type: "task.progress", id: "t", note: "posttooluse" } });
    clock.t += 30_000;
    await d.sweep();
    expect(store.get("p", "t")?.state).toBe("working");
  });
});
