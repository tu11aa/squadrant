// packages/core/src/__tests__/daemon.test.ts
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDaemon, crewTag } from "../daemon/reduce.js";
import { createStore } from "../store.js";
import type { TaskRecord } from "@squadrant/shared";

function rec(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id, project: "p", provider: "claude", mode: "interactive",
    state: "submitted", task: "t", createdAt: 1, lastHeartbeat: 1,
    lastEvent: "", heartbeatBudgetMs: 1000,
    attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
    ...overrides,
  };
}

describe("daemon handler", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-d-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("ingests an event and persists the new state", async () => {
    const store = createStore(dir);
    store.put(rec("t1"));
    const d = createDaemon({ store, now: () => 2000 });
    const r = await d.handle({ kind: "event", event: { type: "task.started", id: "t1" }, project: "p" });
    expect((r as TaskRecord).state).toBe("working");
    expect(store.get("p", "t1")?.state).toBe("working");
  });

  it("answers a status query from the store", async () => {
    const store = createStore(dir);
    store.put(rec("t1"));
    const d = createDaemon({ store, now: () => 2000 });
    const r = await d.handle({ kind: "status", project: "p", id: "t1" });
    expect((r as TaskRecord).id).toBe("t1");
  });

  it("rejects reply to a non-blocked task", async () => {
    const store = createStore(dir);
    store.put(rec("t1", { state: "working" }));
    const d = createDaemon({ store, now: () => 2000 });
    await expect(
      d.handle({ kind: "reply", project: "p", id: "t1", message: "x" }),
    ).rejects.toThrow(/not blocked/i);
  });

  it("reconcile: working headless task with dead pid → failed", async () => {
    const store = createStore(dir);
    store.put(rec("h1", { state: "working", mode: "headless", pid: 999999 }));
    const d = createDaemon({ store, now: () => 5000, isPidAlive: () => false });
    await d.reconcile();
    expect(store.get("p", "h1")?.state).toBe("failed");
    expect(store.get("p", "h1")?.error).toMatch(/orphan|daemon restart/i);
  });

  it("reconcile: orphaned cross-project dispatch reports 'unknown — re-verify', not failed (#585)", async () => {
    const store = createStore(dir);
    store.put(rec("h2", { state: "working", mode: "headless", pid: 999999, project: "b", originProject: "a" }));
    const notify = vi.fn();
    const d = createDaemon({ store, now: () => 5000, isPidAlive: () => false, notify });
    await d.reconcile();
    const msgs = notify.mock.calls.filter((c) => c[0].project === "a").map((c) => c[0].message as string);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatch(/unknown/i);
    expect(msgs[0]).toMatch(/re-verify/i);
    expect(msgs[0]).toMatch(/do NOT re-dispatch/);
    expect(msgs[0]).not.toContain("⛔");
    expect(msgs[0]).not.toMatch(/failed/);
  });

  it("an observed failure of a cross-project dispatch still reports failed (#585)", async () => {
    const store = createStore(dir);
    store.put(rec("h3", { state: "working", mode: "headless", project: "b", originProject: "a" }));
    const notify = vi.fn();
    const d = createDaemon({ store, now: () => 5000, notify });
    await d.handle({ kind: "event", project: "b", event: { type: "task.failed", id: "h3", error: "boom" } });
    const msgs = notify.mock.calls.filter((c) => c[0].project === "a").map((c) => c[0].message as string);
    expect(msgs).toHaveLength(1);
    expect(msgs[0]).toMatch(/⛔.*failed — boom/);
  });

  // #139: on daemon restart a LIVE interactive crew's cmux pane survives the
  // bounce, so it must NOT be moved to 'stalled' (the old behavior false-stalled
  // it AND fired CREW STALLED). Only a PROVABLY-gone surface is terminalized.
  it("reconcile: interactive orphan with a GONE surface → cancelled (silent) (#139)", async () => {
    const store = createStore(dir);
    store.put(rec("i1", { state: "working", mode: "interactive" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 5000, isSurfaceAlive: async () => "gone", notify: async (a) => { calls.push(a); } });
    await d.reconcile();
    expect(store.get("p", "i1")?.state).toBe("cancelled");
    expect(calls.length).toBe(0); // silent — no CREW STALLED re-emitted
  });

  it("reconcile: interactive orphan with a LIVE surface stays working (reattachable) (#139)", async () => {
    const store = createStore(dir);
    store.put(rec("i2", { state: "working", mode: "interactive" }));
    const d = createDaemon({ store, now: () => 5000, isSurfaceAlive: async () => "alive" });
    await d.reconcile();
    expect(store.get("p", "i2")?.state).toBe("working");
  });

  it("reconcile: interactive orphan with UNKNOWN surface liveness stays working (never false-cancel) (#139)", async () => {
    const store = createStore(dir);
    store.put(rec("i3", { state: "working", mode: "interactive" }));
    const d = createDaemon({ store, now: () => 5000, isSurfaceAlive: async () => "unknown" });
    await d.reconcile();
    expect(store.get("p", "i3")?.state).toBe("working");
  });

  it("reconcile: working headless task with live pid → stays working", async () => {
    const store = createStore(dir);
    store.put(rec("h2", { state: "working", mode: "headless", pid: 4242 }));
    const d = createDaemon({ store, now: () => 5000, isPidAlive: () => true });
    await d.reconcile();
    expect(store.get("p", "h2")?.state).toBe("working");
  });

  // #259: crash-restart re-ran reconcile() → launchHeadless → real spawn, multiplying
  // orphans. An in-flight launch (no pid yet) must not be failed by reconcile.
  it("reconcile: headless task with in-flight launch is not marked failed (#259)", async () => {
    const store = createStore(dir);
    store.put(rec("hif", { state: "submitted", mode: "headless" }));
    const d = createDaemon({
      store, now: () => 5000,
      isPidAlive: () => false,
      isHeadlessInFlight: (id) => id === "hif",
    });
    await d.reconcile();
    expect(store.get("p", "hif")?.state).toBe("submitted");
  });

  it("sweep: marks an over-budget working HEADLESS task stalled", async () => {
    const store = createStore(dir);
    store.put(rec("s1", { mode: "headless", state: "working", lastHeartbeat: 0, heartbeatBudgetMs: 100 }));
    const d = createDaemon({ store, now: () => 1000 });
    await d.sweep();
    expect(store.get("p", "s1")?.state).toBe("stalled");
  });

  // #795: a captain-address sidecar (captain.json, no id/project) in the records
  // dir must not abort the whole sweep — the body still runs and reaps a stalled
  // task, proving the sweep did real work rather than merely not throwing.
  it("sweep: resolves and still reaps a stalled task when a captain.json sidecar is present (#795)", async () => {
    const store = createStore(dir);
    store.put(rec("s1", { mode: "headless", state: "working", lastHeartbeat: 0, heartbeatBudgetMs: 100 }));
    writeFileSync(
      join(dir, "p", "captain.json"),
      JSON.stringify({ agent: "opencode", directory: "/tmp/x", launchedAt: "2026-01-01T00:00:00.000Z" }),
    );
    const d = createDaemon({ store, now: () => 1000 });
    await expect(d.sweep()).resolves.toBeUndefined();
    expect(store.get("p", "s1")?.state).toBe("stalled");
  });

  // #354: a quiet INTERACTIVE crew with no tool in flight is alive-thinking, NOT
  // awaiting-input — the watchdog no longer flips it. It stays `working` and the
  // sweep emits a distinct, non-alarming CREW QUIET notify (once per episode).
  // #466: firstTurnConfirmedAt must be SET to take the "deep thinking" path;
  // unset means the first turn may not have landed → CREW UNDELIVERED instead.
  it("sweep: over-budget INTERACTIVE task with no tool in flight stays working + CREW QUIET (#354)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("s1i", { mode: "interactive", state: "working", lastHeartbeat: 0,
      heartbeatBudgetMs: 100, firstTurnConfirmedAt: 1,  // confirmed → "deep thinking" path
      attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    const d = createDaemon({ store, now: () => 1000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(store.get("p", "s1i")?.state).toBe("working");
    expect(calls.length).toBe(1);
    expect(calls[0].message).toMatch(/CREW QUIET/);
    expect(calls[0].event.type).toBe("task.quiet");
  });

  // #466: an interactive crew whose first turn is undelivered past the dedicated
  // (createdAt-based) budget must emit CREW UNDELIVERED — not "deep thinking" —
  // even when no resendFirstTurn capability is wired (pure unit test / non-cmux
  // deployment), which preserves the prior alert-only behavior as a fallback.
  it("sweep: interactive task with NO firstTurnConfirmedAt past the undelivered budget → CREW UNDELIVERED (#466)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    // firstTurnConfirmedAt intentionally absent — first turn may not have landed
    store.put(rec("u1", { mode: "interactive", state: "working", createdAt: 0, lastHeartbeat: 0,
      heartbeatBudgetMs: 100, attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    const d = createDaemon({ store, now: () => 1000, firstTurnUndeliveredBudgetMs: 100, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(store.get("p", "u1")?.state).toBe("working"); // state unchanged
    expect(calls.length).toBe(1);
    expect(calls[0].message).toMatch(/CREW UNDELIVERED/);
    expect(calls[0].message).toMatch(/re-send/i);
    expect(calls[0].event.type).toBe("task.warn"); // actionable warn vehicle (#1017: never informational task.quiet)
  });

  // #466: same crew but WITH firstTurnConfirmedAt set → normal "deep thinking" path.
  it("sweep: interactive quiet task WITH firstTurnConfirmedAt → CREW QUIET, not UNDELIVERED (#466)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("u2", { mode: "interactive", state: "working", lastHeartbeat: 0,
      firstTurnConfirmedAt: 50,  // first turn landed
      heartbeatBudgetMs: 100, attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    const d = createDaemon({ store, now: () => 1000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(store.get("p", "u2")?.state).toBe("working");
    expect(calls.length).toBe(1);
    expect(calls[0].message).toMatch(/CREW QUIET/);
    expect(calls[0].message).not.toMatch(/UNDELIVERED/);
  });

  // #466: task within the undelivered budget (measured from createdAt) — no
  // UNDELIVERED (not yet timed out).
  it("sweep: interactive task within the undelivered budget with NO firstTurnConfirmedAt → no notification (#466)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("u3", { mode: "interactive", state: "working", createdAt: 950, lastHeartbeat: 950,
      heartbeatBudgetMs: 100, attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 950 }] }));
    const d = createDaemon({ store, now: () => 1000, firstTurnUndeliveredBudgetMs: 100, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls.length).toBe(0); // within budget → silent
  });

  // #466-single DEFECT 1: CREW UNDELIVERED must also fire for a spawned interactive
  // crew still in `submitted` (never received task.started — the first turn was
  // dropped before CC could process it). The prior fix only wired UNDELIVERED under
  // `working`, so a silently-dropped crew was never flagged.
  it("sweep: interactive `submitted` task past the undelivered budget with no firstTurnConfirmedAt → CREW UNDELIVERED (#466-single)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("s-undelivered", { mode: "interactive", state: "submitted", createdAt: 0, lastHeartbeat: 0,
      heartbeatBudgetMs: 100, attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    const d = createDaemon({ store, now: () => 1000, firstTurnUndeliveredBudgetMs: 100, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(store.get("p", "s-undelivered")?.state).toBe("submitted"); // state unchanged
    expect(calls.length).toBe(1);
    expect(calls[0].message).toMatch(/CREW UNDELIVERED/);
    expect(calls[0].message).toMatch(/re-send/i);
    expect(calls[0].event.type).toBe("task.warn");
  });

  // A `submitted` crew within the undelivered budget must NOT fire (no false alarm).
  it("sweep: interactive `submitted` task WITHIN the undelivered budget → no notification (#466-single)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("s-ok", { mode: "interactive", state: "submitted", createdAt: 950, lastHeartbeat: 950,
      heartbeatBudgetMs: 100, attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 950 }] }));
    const d = createDaemon({ store, now: () => 1000, firstTurnUndeliveredBudgetMs: 100, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls.length).toBe(0);
  });

  // ─── #466 self-heal: auto-resend the first turn instead of only alerting ────

  // The core self-heal contract: once the undelivered budget elapses, the daemon
  // calls the injected resendFirstTurn hook and — on a positively-confirmed
  // delivery — stamps firstTurnConfirmedAt itself, with NO manual `crew send`.
  // heartbeatBudgetMs is deliberately huge and lastHeartbeat is fresh (990, 10ms
  // before `now`) to prove the undelivered check is decoupled from heartbeat
  // liveness — a heartbeat that keeps resetting must NOT mask a genuinely
  // undelivered first turn (the root-cause finding from #466's frozen frame).
  it("sweep: past-budget working task auto-resends and self-confirms without a manual crew send (#466 self-heal)", async () => {
    const store = createStore(dir);
    const notifyCalls: any[] = [];
    const resendCalls: TaskRecord[] = [];
    store.put(rec("heal1", { mode: "interactive", state: "working", createdAt: 0, lastHeartbeat: 990,
      heartbeatBudgetMs: 86_400_000, // huge — the old quiet-based check would never fire on this
      attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 990 }] }));
    const d = createDaemon({
      store, now: () => 1000,
      firstTurnUndeliveredBudgetMs: 100,
      notify: async (a) => { notifyCalls.push(a); },
      resendFirstTurn: async (r) => { resendCalls.push(r); return { delivered: true }; },
    });
    await d.sweep();
    expect(resendCalls.length).toBe(1);
    expect(resendCalls[0].id).toBe("heal1");
    expect(store.get("p", "heal1")?.state).toBe("working"); // no forced state transition
    expect(store.get("p", "heal1")?.firstTurnConfirmedAt).toBe(1000); // self-stamped
    expect(notifyCalls.some((c) => /AUTO-RESENT/.test(c.message))).toBe(true);
  });

  // The `submitted` path (crew never even reached task.started) gets the same
  // self-heal treatment.
  it("sweep: past-budget `submitted` task also auto-resends and self-confirms (#466 self-heal)", async () => {
    const store = createStore(dir);
    const resendCalls: TaskRecord[] = [];
    store.put(rec("heal5", { mode: "interactive", state: "submitted", createdAt: 0, lastHeartbeat: 0,
      heartbeatBudgetMs: 86_400_000 }));
    const d = createDaemon({
      store, now: () => 1000,
      firstTurnUndeliveredBudgetMs: 100,
      resendFirstTurn: async (r) => { resendCalls.push(r); return { delivered: true }; },
    });
    await d.sweep();
    expect(resendCalls.length).toBe(1);
    expect(store.get("p", "heal5")?.firstTurnConfirmedAt).toBe(1000);
  });

  // CRITICAL SAFETY: never double-deliver. Once firstTurnConfirmedAt is already
  // set, resendFirstTurn must never be invoked, regardless of how far past the
  // budget the record is.
  it("sweep: never calls resendFirstTurn once firstTurnConfirmedAt is already confirmed (#466 no double-delivery)", async () => {
    const store = createStore(dir);
    const resendCalls: TaskRecord[] = [];
    store.put(rec("heal2", { mode: "interactive", state: "working", createdAt: 0, lastHeartbeat: 0,
      firstTurnConfirmedAt: 5, heartbeatBudgetMs: 86_400_000,
      attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    const d = createDaemon({
      store, now: () => 1000,
      firstTurnUndeliveredBudgetMs: 100,
      resendFirstTurn: async (r) => { resendCalls.push(r); return { delivered: true }; },
    });
    await d.sweep();
    expect(resendCalls.length).toBe(0);
  });

  // CRITICAL SAFETY: the resend must RE-CHECK readiness on its own (never a
  // blind paste) — modeled here by a resendFirstTurn that reports delivered:false
  // when it decides the pane isn't ready. A failed attempt must not corrupt
  // state and must be retried later (debounce test below), not treated as fatal.
  // Also verifies the debounce: a second sweep tick within the cooldown window
  // must NOT re-invoke resendFirstTurn, and a tick after the cooldown elapses
  // DOES retry.
  it("sweep: debounces resend attempts and retries after the cooldown elapses (#466 debounce)", async () => {
    const store = createStore(dir);
    const notifyCalls: any[] = [];
    const resendCalls: TaskRecord[] = [];
    store.put(rec("heal4", { mode: "interactive", state: "working", createdAt: 0, lastHeartbeat: 0,
      heartbeatBudgetMs: 86_400_000,
      attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    let tick = 1000;
    const d = createDaemon({
      store, now: () => tick,
      firstTurnUndeliveredBudgetMs: 100,
      firstTurnResendCooldownMs: 500,
      notify: async (a) => { notifyCalls.push(a); },
      resendFirstTurn: async (r) => { resendCalls.push(r); return { delivered: false }; }, // pane still not ready
    });
    await d.sweep(); // t=1000: first attempt
    expect(resendCalls.length).toBe(1);
    expect(notifyCalls.some((c) => /will retry/i.test(c.message))).toBe(true);
    tick = 1200; // 200ms later — inside the 500ms cooldown
    await d.sweep();
    expect(resendCalls.length).toBe(1); // debounced
    tick = 1600; // 600ms after the first attempt — cooldown elapsed
    await d.sweep();
    expect(resendCalls.length).toBe(2); // retried
    expect(store.get("p", "heal4")?.firstTurnConfirmedAt).toBeUndefined(); // never fabricated
  });

  // #466: task.first-turn.confirmed event stamps firstTurnConfirmedAt on the record.
  it("task.first-turn.confirmed stamps firstTurnConfirmedAt on the record (#466)", async () => {
    const store = createStore(dir);
    store.put(rec("fc1", { state: "working" }));
    const d = createDaemon({ store, now: () => 500 });
    const updated = await d.handle({
      kind: "event", project: "p",
      event: { type: "task.first-turn.confirmed", id: "fc1" },
    }) as import("@squadrant/shared").TaskRecord;
    expect(updated.firstTurnConfirmedAt).toBe(500);
    expect(store.get("p", "fc1")?.firstTurnConfirmedAt).toBe(500);
  });

  // #470: UserPromptSubmit fires on every prompt (incl. captain crew send follow-ups).
  // The reducer must NOT re-stamp firstTurnConfirmedAt on the second occurrence.
  it("task.first-turn.confirmed is idempotent — second event does not re-stamp firstTurnConfirmedAt (#470)", async () => {
    const store = createStore(dir);
    store.put(rec("fc2", { state: "working" }));
    let tick = 500;
    const d = createDaemon({ store, now: () => tick });
    // First confirmation stamps at 500.
    await d.handle({ kind: "event", project: "p", event: { type: "task.first-turn.confirmed", id: "fc2" } });
    expect(store.get("p", "fc2")?.firstTurnConfirmedAt).toBe(500);
    // Second confirmation (e.g. from a captain crew send follow-up) must not change the field.
    tick = 999;
    const second = await d.handle({
      kind: "event", project: "p",
      event: { type: "task.first-turn.confirmed", id: "fc2" },
    }) as import("@squadrant/shared").TaskRecord;
    expect(second.firstTurnConfirmedAt).toBe(500);
    expect(store.get("p", "fc2")?.firstTurnConfirmedAt).toBe(500);
  });

  // #354: an interactive crew with a tool in flight (PreToolUse, no PostToolUse)
  // past the tool-stall budget IS a hung tool call → stalled, with a tool-named,
  // recoverable CREW STALLED warn.
  it("sweep: INTERACTIVE crew with a hung tool past tool-stall budget → stalled + CREW STALLED(tool) (#354)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("s1t", { mode: "interactive", state: "working", lastHeartbeat: 0,
      heartbeatBudgetMs: 100, pendingTool: { name: "Bash", since: 0 },
      attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    // now far beyond the 10-min default tool-stall budget
    const d = createDaemon({ store, now: () => 11 * 60_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(store.get("p", "s1t")?.state).toBe("stalled");
    expect(calls.length).toBe(1);
    expect(calls[0].message).toMatch(/CREW STALLED.*Bash.*possibly hung/);
  });

  // #354: a long-but-live tool (within the tool-stall budget) does NOT trip —
  // the false-stalled guard for legit multi-minute test suites / builds.
  it("sweep: INTERACTIVE crew with a tool in flight WITHIN tool-stall budget → no stall, no QUIET (#354)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("s1l", { mode: "interactive", state: "working", lastHeartbeat: 0,
      heartbeatBudgetMs: 100, pendingTool: { name: "Bash", since: 0 },
      attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    const d = createDaemon({ store, now: () => 5 * 60_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(store.get("p", "s1l")?.state).toBe("working");
    expect(calls.length).toBe(0);
  });

  // #542: a Stop hook fired (vetoed by #492 because pendingTool looked fresh
  // at the time — lastEvent recorded it anyway) but the matching PostToolUse
  // never arrived. Once the tool window outlives the stall budget, that
  // recorded Stop is positive proof the crew is idle, not hung — recover to
  // awaiting-input (CREW IDLE) instead of a false CREW STALLED.
  it("sweep: stale pendingTool with a recorded turn-completed → recovers to awaiting-input, not stalled (#542)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("s1r", { mode: "interactive", state: "working", lastHeartbeat: 0,
      lastEvent: "task.turn.completed",
      heartbeatBudgetMs: 100, pendingTool: { name: "Bash", since: 0 },
      attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    const d = createDaemon({ store, now: () => 11 * 60_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    const after = store.get("p", "s1r");
    expect(after?.state).toBe("awaiting-input");
    expect(after?.pendingTool).toBeUndefined();
    expect(calls.length).toBe(1);
    expect(calls[0].message).toMatch(/CREW IDLE/);
  });

  it("sweep: recovers a stalled task that has a fresh heartbeat", async () => {
    const store = createStore(dir);
    store.put(rec("s2", { state: "stalled", lastHeartbeat: 990, heartbeatBudgetMs: 100 }));
    const d = createDaemon({ store, now: () => 1000 });
    await d.sweep();
    expect(store.get("p", "s2")?.state).toBe("working");
  });

  it("sweep: stalled task with old heartbeat is NOT recovered", async () => {
    const store = createStore(dir);
    // lastHeartbeat=0, budget=100, now=1000 → 1000-0=1000 > 100 → guard blocks recovery
    store.put(rec("s3", { state: "stalled", lastHeartbeat: 0, heartbeatBudgetMs: 100 }));
    const d = createDaemon({ store, now: () => 1000 });
    await d.sweep();
    expect(store.get("p", "s3")?.state).toBe("stalled");
  });

  // ── #139 backstop: sweep reaps interactive records whose surface is gone ─────
  // Covers opencode crews (no SessionEnd hook) and any missed claude SessionEnd.
  // A provably-gone surface means the crew can never make progress → cancelled,
  // silently (NOT oscillated working↔stalled, NOT a re-fired CREW STALLED).
  it("sweep: interactive WORKING record with a gone surface → cancelled (silent), within 24h budget (#139)", async () => {
    const store = createStore(dir);
    // Heartbeat is FRESH (well within the 24h budget) — proves the reap is
    // liveness-based, not a shorter timeout. The legitimate-idle false-stall fix
    // (#131/#133) keeps the 86400000ms budget; only a dead surface reaps.
    store.put(rec("g1", { mode: "interactive", state: "working", lastHeartbeat: 990, heartbeatBudgetMs: 86_400_000 }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "gone", notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(store.get("p", "g1")?.state).toBe("cancelled");
    expect(calls.length).toBe(0); // silent reap
  });

  it("sweep: interactive AWAITING-INPUT record with a gone surface → cancelled (#139)", async () => {
    const store = createStore(dir);
    store.put(rec("g2", { mode: "interactive", state: "awaiting-input", lastHeartbeat: 990, heartbeatBudgetMs: 86_400_000 }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "gone" });
    await d.sweep();
    expect(store.get("p", "g2")?.state).toBe("cancelled");
  });

  it("sweep: interactive STALLED record with a gone surface → cancelled (not left oscillating) (#139)", async () => {
    const store = createStore(dir);
    store.put(rec("g3", { mode: "interactive", state: "stalled", lastHeartbeat: 990, heartbeatBudgetMs: 86_400_000 }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "gone" });
    await d.sweep();
    expect(store.get("p", "g3")?.state).toBe("cancelled");
  });

  it("sweep: interactive REVIEW record with a gone surface → cancelled, not left awaiting an approval that never comes (#599)", async () => {
    const store = createStore(dir);
    store.put(rec("g4", { mode: "interactive", state: "review", reviewNote: "ready", lastHeartbeat: 990, heartbeatBudgetMs: 86_400_000 }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "gone" });
    await d.sweep();
    expect(store.get("p", "g4")?.state).toBe("cancelled");
  });

  // The critical non-regression: a LEGITIMATELY-IDLE live crew (surface alive)
  // that is over its heartbeat budget must NEVER be reaped. Post-#354 a quiet
  // thinking crew stays `working` (CREW QUIET, not awaiting-input); the point of
  // this test — alive/unknown surfaces are not false-reaped — still holds.
  it("sweep: interactive over-budget record with a LIVE surface → stays working, not reaped (#139/#354)", async () => {
    const store = createStore(dir);
    store.put(rec("g4", { mode: "interactive", state: "working", lastHeartbeat: 0, heartbeatBudgetMs: 100,
      attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "alive" });
    await d.sweep();
    expect(store.get("p", "g4")?.state).toBe("working");
  });

  it("sweep: interactive over-budget record with UNKNOWN surface → stays working, never false-reaped (#139/#354)", async () => {
    const store = createStore(dir);
    store.put(rec("g5", { mode: "interactive", state: "working", lastHeartbeat: 0, heartbeatBudgetMs: 100,
      attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }] }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "unknown" });
    await d.sweep();
    expect(store.get("p", "g5")?.state).toBe("working");
  });

  it("sweep: deletes terminal records older than TTL, keeps fresh terminal and old non-terminal (#378 GC)", async () => {
    const store = createStore(dir);
    const EIGHT_DAYS_MS = 8 * 24 * 60 * 60 * 1000;
    const NOW = 1_000_000_000;

    // (a) cancelled, lastHeartbeat 8 days ago → should be GC'd
    store.put(rec("gc-old-term", { state: "cancelled", createdAt: NOW - EIGHT_DAYS_MS, lastHeartbeat: NOW - EIGHT_DAYS_MS, heartbeatBudgetMs: 86_400_000 }));
    // (b) cancelled, lastHeartbeat 1 min ago → should stay
    store.put(rec("gc-fresh-term", { state: "cancelled", createdAt: NOW - 60000, lastHeartbeat: NOW - 60000, heartbeatBudgetMs: 86_400_000 }));
    // (c) working, lastHeartbeat 8 days ago → should stay (non-terminal)
    store.put(rec("gc-old-live", { state: "working", createdAt: NOW - EIGHT_DAYS_MS, lastHeartbeat: NOW - EIGHT_DAYS_MS, heartbeatBudgetMs: 86_400_000, mode: "headless" }));

    const d = createDaemon({ store, now: () => NOW });
    await d.sweep();

    expect(store.get("p", "gc-old-term")).toBeUndefined();
    expect(store.get("p", "gc-fresh-term")?.state).toBe("cancelled");
    expect(store.get("p", "gc-old-live")).toBeTruthy();
  });

  it("sweep: headless records are never surface-reaped (pid is their liveness) (#139)", async () => {
    const store = createStore(dir);
    // A headless working record with a fresh heartbeat: even if isSurfaceAlive
    // says 'gone', headless mode must ignore it (it has no cmux surface).
    store.put(rec("g6", { mode: "headless", state: "working", lastHeartbeat: 990, heartbeatBudgetMs: 1000 }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "gone" });
    await d.sweep();
    expect(store.get("p", "g6")?.state).toBe("working");
  });

  // ── Issue #227: SessionEnd surface-liveness gate ─────────────────────────
  // A task.session.ended event must ONLY terminalize the record when the
  // crew's surface is PROVABLY gone. If the surface is alive or liveness is
  // unknown, the event is a no-op — prevents a nested/spurious SessionEnd
  // from false-cancelling a live working crew (#227 regression). The
  // 'gone'-only / 'unknown'-never-reaps semantics are identical to the sweep.
  it("event: task.session.ended on a LIVE interactive surface → no-op, NOT cancelled (#227)", async () => {
    const store = createStore(dir);
    store.put(rec("s227a", { mode: "interactive", name: "crew-1", state: "working" }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "alive" });
    const r = await d.handle({ kind: "event", project: "p", event: { type: "task.session.ended", id: "s227a" } });
    expect((r as TaskRecord).state).toBe("working");
    expect(store.get("p", "s227a")?.state).toBe("working");
  });

  it("event: task.session.ended on UNKNOWN surface liveness → no-op, NOT cancelled (#227)", async () => {
    const store = createStore(dir);
    store.put(rec("s227b", { mode: "interactive", name: "crew-1", state: "awaiting-input" }));
    // No isSurfaceAlive passed → defaults to always-unknown
    const d = createDaemon({ store, now: () => 1000 });
    const r = await d.handle({ kind: "event", project: "p", event: { type: "task.session.ended", id: "s227b" } });
    expect((r as TaskRecord).state).toBe("awaiting-input");
    expect(store.get("p", "s227b")?.state).toBe("awaiting-input");
  });

  it("event: task.session.ended on a GONE surface → cancelled (#139 regression preserved) (#227)", async () => {
    const store = createStore(dir);
    store.put(rec("s227c", { mode: "interactive", name: "crew-1", state: "blocked", question: "?" }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "gone" });
    const r = await d.handle({ kind: "event", project: "p", event: { type: "task.session.ended", id: "s227c" } });
    expect((r as TaskRecord).state).toBe("cancelled");
    expect(store.get("p", "s227c")?.state).toBe("cancelled");
  });

  it("event: task.session.ended from the pid floor terminalizes even with the cmux tab alive (#1186 F1)", async () => {
    const store = createStore(dir);
    store.put(rec("s227e", { mode: "interactive", name: "crew-1", state: "awaiting-input" }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "alive" });
    const r = await d.handle({ kind: "event", project: "p", event: { type: "task.session.ended", id: "s227e", source: "pid-floor" } });
    expect((r as TaskRecord).state).toBe("cancelled");
  });

  it("event: task.session.ended on an already-terminal task is a no-op regardless of liveness (#227)", async () => {
    const store = createStore(dir);
    store.put(rec("s227d", { state: "done", resultRef: "/r" }));
    const d = createDaemon({ store, now: () => 1000, isSurfaceAlive: async () => "alive" });
    const r = await d.handle({ kind: "event", project: "p", event: { type: "task.session.ended", id: "s227d" } });
    expect((r as TaskRecord).state).toBe("done"); // terminal state is absorbing — no state change
  });

  it("dispatch persists submitted then (headless) triggers launch hook", async () => {
    const store = createStore(dir);
    const launched: string[] = [];
    const d = createDaemon({
      store, now: () => 1, isPidAlive: () => true,
      launchHeadless: async (r) => { launched.push(r.id); },
    });
    const r: any = await d.handle({ kind: "dispatch", record: {
      id: "h9", project: "p", provider: "claude", mode: "headless",
      state: "submitted", task: "go", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "dispatch", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }] } });
    expect(r.state).toBe("submitted");
    expect(store.get("p", "h9")).toBeTruthy();
    expect(launched).toEqual(["h9"]);
  });

  // Red-team #4 (High): interactive dispatch with no interactive launcher must
  // FAIL LOUD, never silently sit in `submitted` forever.
  it("dispatch interactive (no launcher) → failed loud, never headless", async () => {
    const store = createStore(dir);
    const launched: string[] = [];
    const d = createDaemon({
      store, now: () => 1, launchHeadless: async (r) => { launched.push(r.id); },
    });
    const r: any = await d.handle({ kind: "dispatch", record: {
      id: "i9", project: "p", provider: "claude", mode: "interactive",
      state: "submitted", task: "go", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "dispatch", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }] } });
    expect(launched).toEqual([]);                 // headless launcher untouched
    expect(r.state).toBe("failed");               // loud, not black-hole
    expect(r.lastEvent).toBe("no-launcher");
    expect(r.error).toMatch(/interactive mode is not yet implemented/i);
    expect(store.get("p", "i9")?.state).toBe("failed"); // persisted
  });

  it("dispatch records the brief via recordDispatch and stamps briefSeq before launching", async () => {
    const store = createStore(dir);
    const launched: Array<number | undefined> = [];
    const d = createDaemon({
      store, now: () => 1,
      recordDispatch: async () => 42,
      launchInteractive: async (r) => { launched.push(r.briefSeq); },
    });
    const r: any = await d.handle({ kind: "dispatch", record: {
      id: "b1", project: "p", provider: "claude", mode: "interactive",
      state: "submitted", task: "go", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "dispatch", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }] } });
    expect(r.briefSeq).toBe(42);
    expect(store.get("p", "b1")?.briefSeq).toBe(42);
    expect(launched).toEqual([42]);
  });

  const dispatchRec = (id: string, task: string): any => ({
    id, project: "p", provider: "claude", mode: "interactive",
    state: "submitted", task, createdAt: 1, lastHeartbeat: 1,
    lastEvent: "dispatch", heartbeatBudgetMs: 1000,
    attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }] });
  const LONG = "## Objective\nLine two\n" + "x".repeat(400);

  it("a recorded brief shrinks TaskRecord.task to a one-line title; the launcher and the mailbox still get the whole brief", async () => {
    const store = createStore(dir);
    const recorded: string[] = [];
    const launched: string[] = [];
    const d = createDaemon({
      store, now: () => 1,
      recordDispatch: async (r) => { recorded.push(r.task); return 7; },
      launchInteractive: async (r) => { launched.push(r.task); },
    });
    const r: any = await d.handle({ kind: "dispatch", record: dispatchRec("s1", LONG) });
    expect(r.task).toBe("Line two");
    expect(store.get("p", "s1")?.task).toBe("Line two");
    expect(recorded).toEqual([LONG]);
    expect(launched).toEqual([LONG]);
  });

  it("a headless launcher gets the whole brief too", async () => {
    const store = createStore(dir);
    const launched: string[] = [];
    const d = createDaemon({
      store, now: () => 1,
      recordDispatch: async () => 1,
      launchHeadless: async (r) => { launched.push(r.task); },
    });
    await d.handle({ kind: "dispatch", record: { ...dispatchRec("s2", LONG), mode: "headless" } });
    expect(launched).toEqual([LONG]);
    expect(store.get("p", "s2")?.task).toBe("Line two");
  });

  it("without a recorded brief (recordDispatch failed or absent) the record keeps the full text rather than lose it", async () => {
    const store = createStore(dir);
    const failing = createDaemon({
      store, now: () => 1,
      recordDispatch: async () => { throw new Error("disk full"); },
      launchInteractive: async () => {},
    });
    await failing.handle({ kind: "dispatch", record: dispatchRec("s3", LONG) });
    expect(store.get("p", "s3")?.task).toBe(LONG);
    const bare = createDaemon({ store, now: () => 1, launchInteractive: async () => {} });
    await bare.handle({ kind: "dispatch", record: dispatchRec("s4", LONG) });
    expect(store.get("p", "s4")?.task).toBe(LONG);
  });

  it("a cross-project delegation notice carries the whole brief, not the stored title", async () => {
    const store = createStore(dir);
    const messages: string[] = [];
    const d = createDaemon({
      store, now: () => 1,
      recordDispatch: async () => 3,
      notify: ((o: { message: string }) => { messages.push(o.message); }) as any,
    });
    await d.handle({ kind: "dispatch", record: { ...dispatchRec("s5", LONG), originProject: "other" } });
    expect(messages[0]).toContain(LONG);
  });

  it("a failing recordDispatch never blocks the dispatch", async () => {
    const store = createStore(dir);
    const d = createDaemon({
      store, now: () => 1,
      recordDispatch: async () => { throw new Error("disk full"); },
      launchInteractive: async () => {},
    });
    const r: any = await d.handle({ kind: "dispatch", record: {
      id: "b2", project: "p", provider: "claude", mode: "interactive",
      state: "submitted", task: "go", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "dispatch", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }] } });
    expect(r.state).toBe("submitted");
    expect(r.briefSeq).toBeUndefined();
  });

  it("dispatch interactive uses launchInteractive when wired (forward hook)", async () => {
    const store = createStore(dir);
    const launched: string[] = [];
    const d = createDaemon({
      store, now: () => 1, launchInteractive: async (r) => { launched.push(r.id); },
    });
    const r: any = await d.handle({ kind: "dispatch", record: {
      id: "i10", project: "p", provider: "claude", mode: "interactive",
      state: "submitted", task: "go", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "dispatch", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }] } });
    expect(launched).toEqual(["i10"]);
    expect(r.state).toBe("submitted"); // launcher owns the lifecycle, not failed
  });

  it("dispatch headless: launchHeadless rejection drives task failed, daemon does not throw", async () => {
    const store = createStore(dir);
    const d = createDaemon({
      store, now: () => 1, isPidAlive: () => true,
      launchHeadless: async () => { throw new Error("no adapter for gemini"); },
    });
    const r: any = await d.handle({ kind: "dispatch", record: {
      id: "g9", project: "p", provider: "gemini", mode: "headless",
      state: "submitted", task: "go", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "dispatch", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }] } });
    expect(r.state).toBe("submitted"); // dispatch returns immediately
    await new Promise((res) => setTimeout(res, 10)); // let the rejection settle
    const after = store.get("p", "g9");
    expect(after?.state).toBe("failed");
    expect(after?.error).toBe("no adapter for gemini");
  });

  it("gate-resolve marks the gate resolved and calls resolveInteractiveGate", async () => {
    const calls: any[] = [];
    const recIn: any = {
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "blocked", task: "x", createdAt: 1, lastHeartbeat: 1, lastEvent: "",
      heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a", startedAt: 1, lastHeartbeatAt: 1 }],
      gates: [{ gateId: "g1", taskId: "t1", kind: "input", question: "?", state: "pending", createdAt: 1 }],
    };
    const store: any = {
      put: vi.fn(),
      get: vi.fn(),
      list: vi.fn(),
      listAll: () => [recIn],
      quarantine: vi.fn(),
    };
    const d = createDaemon({
      store,
      now: () => 100,
      resolveInteractiveGate: (taskId: string, payload: unknown) => { calls.push(["answer", taskId, payload]); },
    });
    const res: any = await d.handle({ kind: "gate-resolve", project: "p", gateId: "g1", resolvedBy: "captain", payload: { text: "ok" } });
    expect(store.put).toHaveBeenCalled();
    const written = (store.put as any).mock.calls[0][0];
    expect(written.gates[0].state).toBe("resolved");
    expect(written.gates[0].resolvedBy).toBe("captain");
    expect(calls).toEqual([["answer", "t1", { text: "ok" }]]);
  });

  // Regression: daemon must route provider=codex interactive dispatch to the
  // injected launchInteractive hook (which squadrantd wires to CodexInteractiveDriver).
  it("daemon routes codex interactive dispatch to the driver", async () => {
    const calls: any[] = [];
    const fakeDriver = {
      dispatch: vi.fn().mockImplementation(async (rec: any) => { calls.push(["dispatch", rec.id]); }),
      reattach: vi.fn(),
      say: vi.fn(), steer: vi.fn(), interrupt: vi.fn(), answer: vi.fn(),
    } as any;
    const store = createStore(dir);
    const d = createDaemon({
      store, now: () => 1,
      launchInteractive: (rec) =>
        rec.provider === "codex"
          ? fakeDriver.dispatch(rec)
          : Promise.reject(new Error("unhandled")),
    });
    const record: any = {
      id: "t1", project: "p", provider: "codex", mode: "interactive",
      state: "submitted", task: "hi", createdAt: 1, lastHeartbeat: 1, lastEvent: "",
      heartbeatBudgetMs: 1000, attempts: [{ attemptId: "a", startedAt: 1, lastHeartbeatAt: 1 }],
    };
    await d.handle({ kind: "dispatch", record });
    expect(calls).toEqual([["dispatch", "t1"]]);
  });
});

// ── Issue #184: crew close must terminalize daemon task silently ─────────────
describe("daemon – crew close terminalization (#184)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-d-cancel-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("task.cancelled on blocked task → state 'cancelled', no notify fired", async () => {
    const store = createStore(dir);
    store.put(rec("t-cancel", { state: "blocked", question: "awaiting captain?" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.cancelled", id: "t-cancel", reason: "closed by captain" } });
    expect(store.get("p", "t-cancel")?.state).toBe("cancelled");
    expect(calls.length).toBe(0); // captain-initiated close is silent — no CREW CANCELLED push
  });

  it("task.cancelled on working task → cancelled, no notify fired", async () => {
    const store = createStore(dir);
    store.put(rec("t-cancel-w", { state: "working" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.cancelled", id: "t-cancel-w" } });
    expect(store.get("p", "t-cancel-w")?.state).toBe("cancelled");
    expect(calls.length).toBe(0);
  });

  it("task.cancelled on awaiting-input task → cancelled, no notify fired", async () => {
    const store = createStore(dir);
    store.put(rec("t-cancel-i", { state: "awaiting-input" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.cancelled", id: "t-cancel-i" } });
    expect(store.get("p", "t-cancel-i")?.state).toBe("cancelled");
    expect(calls.length).toBe(0);
  });
});

// ── Bug #183: silent re-block — blocked crew misses second permission prompt ──
// Root cause: runCrewSend emits no resume event for blocked tasks.
// task.progress keeps state=blocked (anti-auto-unblock, state-machine:58).
// A second task.blocked on an already-blocked task hits the idempotency guard
// (state-machine:69) and firePush prev===next swallows it silently.
// Fix: runCrewSend must emit task.started for blocked/awaiting-input tasks
// before sending to pane — clearing to working so the next real block re-fires.
describe("daemon – blocked crew resume path (#183)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-d-resume-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("blocked + task.progress stays blocked AND second task.blocked fires NO notify (bug path)", async () => {
    // Demonstrates the silent-miss: without a resume event the captain never
    // learns about the second permission prompt.
    const store = createStore(dir);
    store.put(rec("t-miss", { state: "blocked", question: "first prompt" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    // Captain sends answer via pane → crew resumes → PostToolUse fires progress
    await d.handle({ kind: "event", project: "p", event: { type: "task.progress", id: "t-miss", note: "posttooluse" } });
    expect(store.get("p", "t-miss")?.state).toBe("blocked"); // stays blocked (correct per anti-auto-unblock)
    // Crew hits a second permission prompt
    await d.handle({ kind: "event", project: "p", event: { type: "task.blocked", id: "t-miss", reason: "r", question: "second prompt" } });
    expect(store.get("p", "t-miss")?.state).toBe("blocked");
    expect(calls.length).toBe(0); // second block silently absorbed — captain missed it
  });

  it("blocked + task.started (resume) → working + second task.blocked fires CREW BLOCKED (#183 fix path)", async () => {
    // The fix: runCrewSend emits task.started before sendToPane so the crew
    // re-enters working state and the next real block fires a fresh notification.
    const store = createStore(dir);
    store.put(rec("t-fix", { state: "blocked", question: "first prompt" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    // runCrewSend emits task.started before delivering captain's answer to pane
    await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t-fix" } });
    expect(store.get("p", "t-fix")?.state).toBe("working"); // cleared to working
    expect(store.get("p", "t-fix")?.question).toBeUndefined(); // question cleared
    // Crew hits a second permission prompt
    await d.handle({ kind: "event", project: "p", event: { type: "task.blocked", id: "t-fix", reason: "r", question: "second prompt" } });
    expect(store.get("p", "t-fix")?.state).toBe("blocked");
    expect(calls.length).toBe(1); // CREW BLOCKED fired for second prompt
    expect(calls[0].message).toContain("CREW BLOCKED");
    expect(calls[0].message).toContain("second prompt");
  });

  // ── #214: DONE message preservation (unified formatter) ───────────────────
  it("CREW DONE prefers the crew's signal-done message over the task snippet", async () => {
    const store = createStore(dir);
    store.put(rec("t-dm", { state: "working", task: "the original assigned task" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.done", id: "t-dm", resultRef: "/r", message: "fixed the formatter, all tests pass" } });
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toBe("CREW DONE [claude/t-dm]: fixed the formatter, all tests pass");
  });

  it("CREW DONE falls back to the task snippet when no message is provided", async () => {
    const store = createStore(dir);
    store.put(rec("t-ds", { state: "working", task: "implement the thing" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.done", id: "t-ds", resultRef: "/r" } });
    expect(calls[0].message).toBe("CREW DONE [claude/t-ds]: implement the thing");
  });

  it("does not push CREW DONE for a crew under operator takeover (#649)", async () => {
    // A held crew finishing the OPERATOR's ad-hoc work must not tell the captain
    // the delegated task is done — that is the exact misleading signal from prism-app.
    const store = createStore(dir);
    store.put(rec("t-held", { state: "working", operatorHold: { since: 1000 } }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.done", id: "t-held", resultRef: "/r" } });
    expect(calls).toEqual([]);
  });

  // ── #599: review-gate checkpoint ───────────────────────────────────────────
  describe("CREW REVIEW (#599)", () => {
    it("working + task.review → state 'review' (NOT terminal) and fires CREW REVIEW with the crew's summary", async () => {
      const store = createStore(dir);
      store.put(rec("t-rv", { state: "working", project: "p", name: "review-1" }));
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.review", id: "t-rv", message: "added the CLI flag, tests green" } });
      expect(store.get("p", "t-rv")?.state).toBe("review");
      expect(calls).toHaveLength(1);
      expect(calls[0].message).toContain("CREW REVIEW");
      expect(calls[0].message).toContain("added the CLI flag, tests green");
    });

    it("task.review is NOT in TERMINAL_STATES — the task stays alive, unlike done/failed/cancelled", async () => {
      const store = createStore(dir);
      store.put(rec("t-rv2", { state: "working" }));
      const d = createDaemon({ store, now: () => 2000 });
      await d.handle({ kind: "event", project: "p", event: { type: "task.review", id: "t-rv2" } });
      // A terminal task would silently absorb a further event; 'review' must not.
      const next = await d.handle({ kind: "event", project: "p", event: { type: "task.progress", id: "t-rv2", note: "posttooluse" } });
      expect((next as TaskRecord).lastEvent).toBe("task.progress");
    });

    it("captain feedback (task.started, the crew-send reject path) clears review → working, then a re-signal fires CREW REVIEW again", async () => {
      const store = createStore(dir);
      store.put(rec("t-rv3", { state: "review", reviewNote: "first pass" }));
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t-rv3" } });
      expect(store.get("p", "t-rv3")?.state).toBe("working");
      await d.handle({ kind: "event", project: "p", event: { type: "task.review", id: "t-rv3", message: "addressed feedback" } });
      expect(calls).toHaveLength(1); // task.started is not an attention state — only the re-review notifies
      expect(calls[0].message).toContain("CREW REVIEW");
      expect(calls[0].message).toContain("addressed feedback");
    });

    it("a repeated task.review with a CHANGED note notifies again; an identical repeat does not (#1100)", async () => {
      const store = createStore(dir);
      store.put(rec("t-rv5", { state: "review", reviewNote: "first pass" }));
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.review", id: "t-rv5", message: "first pass" } });
      expect(calls).toHaveLength(0);
      await d.handle({ kind: "event", project: "p", event: { type: "task.review", id: "t-rv5", message: "second pass, now with tests" } });
      expect(store.get("p", "t-rv5")?.state).toBe("review");
      expect(calls).toHaveLength(1);
      expect(calls[0].message).toContain("second pass, now with tests");
    });

    it("approve path: task.done with source:'approve' from 'review' terminalizes to done and fires CREW DONE, not CREW REVIEW", async () => {
      const store = createStore(dir);
      store.put(rec("t-rv4", { state: "review", reviewNote: "ready" }));
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.done", id: "t-rv4", resultRef: "", message: "Approved — PR opened: https://x/1", source: "approve" } });
      expect(store.get("p", "t-rv4")?.state).toBe("done");
      expect(calls).toHaveLength(1);
      expect(calls[0].message).toContain("CREW DONE");
    });

    // #605: the review gate must be ENFORCING — a crew's own completion-protocol
    // task.done (no provenance) must not bypass 'review', or `crew approve`
    // becomes unreachable (state already 'done').
    it("crew-originated task.done (no source) from 'review' is vetoed — stays review, no CREW DONE", async () => {
      const store = createStore(dir);
      store.put(rec("t-rv6", { state: "review", reviewNote: "ready" }));
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.done", id: "t-rv6", resultRef: "" } });
      expect(store.get("p", "t-rv6")?.state).toBe("review");
      expect(calls).toHaveLength(0);
    });

    it("review is debounced the same as every other attention state EXCEPT awaiting-input — never suppressed near a captain turn", async () => {
      const store = createStore(dir);
      store.put(rec("t-rv5", { state: "working" }));
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 1000, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t-rv5" } }); // captain turn @1000
      await d.handle({ kind: "event", project: "p", event: { type: "task.review", id: "t-rv5" } }); // @1000, same tick
      expect(calls.filter((c) => c.message.includes("CREW REVIEW"))).toHaveLength(1);
    });

    it("unknown event type 'task.review' would be rejected before this feature — sanity: it is now a KNOWN_EVENT_TYPE", async () => {
      const store = createStore(dir);
      store.put(rec("t-rv6", { state: "working" }));
      const d = createDaemon({ store, now: () => 2000 });
      await expect(
        d.handle({ kind: "event", project: "p", event: { type: "task.review", id: "t-rv6" } }),
      ).resolves.toBeTruthy();
    });
  });

  // ── #210: CREW IDLE debounce ──────────────────────────────────────────────
  // awaiting-input fires CREW IDLE, but must NOT spam during an active
  // captain-driven back-and-forth: a turn-end shortly after the captain's own
  // task.started (crew send/reply) is suppressed; a genuine self-idle delivers.
  describe("CREW IDLE debounce (#210)", () => {
    it("suppresses CREW IDLE when the turn ends within the debounce window of a captain turn", async () => {
      const store = createStore(dir);
      store.put(rec("t-deb", { state: "working" }));
      const calls: any[] = [];
      let nowMs = 10_000;
      const d = createDaemon({ store, now: () => nowMs, notify: async (a) => { calls.push(a); } });
      // Captain sends → task.started (working → working, records lastCaptainTurnAt)
      await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t-deb" } });
      // Crew finishes the turn 3s later (well within the window)
      nowMs = 13_000;
      await d.handle({ kind: "event", project: "p", event: { type: "task.turn.completed", id: "t-deb", turnId: "turn-1" } });
      expect(store.get("p", "t-deb")?.state).toBe("awaiting-input");
      expect(calls.filter((c) => c.message.includes("CREW IDLE"))).toHaveLength(0);
    });

    it("delivers CREW IDLE for a self-idle turn-end long after the captain's last turn", async () => {
      const store = createStore(dir);
      store.put(rec("t-self", { state: "working", provider: "opencode" })); // no text source: generic CREW IDLE (#1017)
      const calls: any[] = [];
      let nowMs = 10_000;
      const d = createDaemon({ store, now: () => nowMs, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t-self" } });
      // Turn ends far outside the debounce window → genuine idle, must deliver
      nowMs = 10_000 + 5 * 60_000;
      await d.handle({ kind: "event", project: "p", event: { type: "task.turn.completed", id: "t-self", turnId: "turn-1" } });
      const idle = calls.filter((c) => c.message.includes("CREW IDLE"));
      expect(idle).toHaveLength(1);
    });

    it("delivers CREW IDLE for a turn-end with no prior captain turn at all", async () => {
      const store = createStore(dir);
      store.put(rec("t-none", { state: "working", provider: "opencode" })); // no text source: generic CREW IDLE (#1017)
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 50_000, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.turn.completed", id: "t-none", turnId: "turn-1" } });
      expect(calls.filter((c) => c.message.includes("CREW IDLE"))).toHaveLength(1);
    });

    // #522: awaiting-input is reached ONLY via a genuine turn-boundary event
    // (never a watchdog guess — see reduce.ts formatMessage). A deliberate
    // turn-end mid-plan (e.g. a long-lived crew pausing between sequential
    // subtasks) is mechanically identical to any other turn-end, so the
    // message must read calm rather than like a possible stall.
    it("uses calm 'awaiting your reply' phrasing, not the old alarming 'review and reply or close' wording (#522)", async () => {
      const store = createStore(dir);
      store.put(rec("t-calm", { state: "working", provider: "opencode" })); // no text source: generic CREW IDLE (#1017)
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 50_000, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.turn.completed", id: "t-calm", turnId: "turn-1" } });
      expect(calls).toHaveLength(1);
      expect(calls[0].message).toBe(`CREW IDLE ${crewTag(store.get("p", "t-calm")!)}: turn ended, awaiting your reply.`);
      expect(calls[0].message).not.toContain("review and reply or close");
    });

    // #763: a turn that died on an API error must read very differently from
    // a genuine turn-end — never worded like a heartbeat stall, since the
    // watchdog's own stall path is a separate, unrelated story.
    it("task.turn.failed produces a CREW-facing message naming an API error, not a stall (#763)", async () => {
      const store = createStore(dir);
      store.put(rec("t-api-err", { state: "working" }));
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 999_999, notify: async (a) => { calls.push(a); } });
      await d.handle({
        kind: "event", project: "p",
        event: { type: "task.turn.failed", id: "t-api-err", turnId: "p1", error: "529 Overloaded" },
      });
      expect(calls).toHaveLength(1);
      expect(calls[0].message).toMatch(/API error/i);
      expect(calls[0].message).not.toMatch(/no heartbeat/i);
      expect(calls[0].message).toContain("529 Overloaded");
    });

    it("does NOT debounce CREW BLOCKED even right after a captain turn", async () => {
      const store = createStore(dir);
      store.put(rec("t-blk", { state: "working" }));
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t-blk" } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.blocked", id: "t-blk", reason: "r", question: "q" } });
      expect(calls.filter((c) => c.message.includes("CREW BLOCKED"))).toHaveLength(1);
    });

    // #492: a long tool-executing turn floods the captain with CREW IDLE ~once
    // per watchdog tick while the daemon's own task state stays 'working'. Root
    // cause: squadrant's daemon wires THREE parallel lifecycle sources for the
    // same interactive crew (cmux-store file-watch, native claude hooks, cmux's
    // forwarded event stream) — any one of them can independently (and
    // erroneously) report task.turn.completed while a real tool call is still
    // open. Reproduced here at the daemon/notify level (not just state-machine)
    // to prove the flood is silenced end-to-end.
    it("a genuinely in-flight tool call absorbs repeated turn.completed flaps with ZERO CREW IDLE fires (#492)", async () => {
      const store = createStore(dir);
      store.put(rec("t-flood", { state: "working", provider: "opencode" })); // no text source: generic CREW IDLE (#1017)
      const calls: any[] = [];
      let nowMs = 100_000; // long past any captain-turn debounce window
      const d = createDaemon({ store, now: () => nowMs, notify: async (a) => { calls.push(a); } });
      // The real tool call starts (PreToolUse) — pendingTool opens.
      await d.handle({ kind: "event", project: "p", event: { type: "task.progress", id: "t-flood", note: "agent.hook.PreToolUse", tool: "Bash" } });
      // Three independent lifecycle sources each flap turn.completed on their
      // own watchdog tick while the SAME tool call is still outstanding.
      for (const t of [110_000, 130_000, 150_000, 170_000]) {
        nowMs = t;
        await d.handle({ kind: "event", project: "p", event: { type: "task.turn.completed", id: "t-flood", turnId: "racy-source" } });
      }
      expect(store.get("p", "t-flood")?.state).toBe("working");
      expect(calls.filter((c) => c.message.includes("CREW IDLE"))).toHaveLength(0);

      // Once the tool genuinely returns, the NEXT turn-end is real and delivers.
      nowMs = 180_000;
      await d.handle({ kind: "event", project: "p", event: { type: "task.progress", id: "t-flood", note: "posttooluse" } });
      nowMs = 190_000;
      await d.handle({ kind: "event", project: "p", event: { type: "task.turn.completed", id: "t-flood", turnId: "racy-source" } });
      expect(store.get("p", "t-flood")?.state).toBe("awaiting-input");
      expect(calls.filter((c) => c.message.includes("CREW IDLE"))).toHaveLength(1);
    });

    // #594a: a crew that armed a background Monitor watch and then genuinely
    // ends its turn (Stop hook, no tool in flight) is not "awaiting the
    // captain" — it will self-resume on its own Monitor notification. Live
    // evidence: real crew task 2506214d fired CREW IDLE 3x for the SAME turnId
    // in a Stop→(auto-resume)→Stop poll loop, 23s and 76s apart, while polling
    // for a background result — exactly this shape end-to-end.
    it("a registered background Monitor absorbs a turn-end with ZERO CREW IDLE fires, and repeated Stop reports never flood (#594a)", async () => {
      const store = createStore(dir);
      store.put(rec("t-monitor", { state: "working" }));
      const calls: any[] = [];
      let nowMs = 100_000;
      const d = createDaemon({ store, now: () => nowMs, notify: async (a) => { calls.push(a); } });
      // Monitor is armed — its own PreToolUse/PostToolUse close almost
      // immediately (unlike a hung tool), but the watch stays outstanding.
      await d.handle({ kind: "event", project: "p", event: { type: "task.progress", id: "t-monitor", note: "agent.hook.PreToolUse", tool: "Monitor" } });
      await d.handle({ kind: "event", project: "p", event: { type: "task.progress", id: "t-monitor", note: "posttooluse" } });
      expect(store.get("p", "t-monitor")?.pendingMonitor).toBeDefined();
      // Real, repeated Stop→auto-resume cycles land as separate turn.completed
      // reports while the Monitor is still armed.
      for (const t of [123_000, 199_000, 275_000]) {
        nowMs = t;
        await d.handle({ kind: "event", project: "p", event: { type: "task.turn.completed", id: "t-monitor", turnId: "poll-loop" } });
      }
      expect(store.get("p", "t-monitor")?.state).toBe("working");
      expect(calls.filter((c) => c.message.includes("CREW IDLE"))).toHaveLength(0);

      // Once the crew explicitly signals done, the Monitor exemption does not
      // block real completion.
      nowMs = 300_000;
      await d.handle({ kind: "event", project: "p", event: { type: "task.done", id: "t-monitor", resultRef: "/r" } });
      expect(store.get("p", "t-monitor")?.state).toBe("done");
    });
  });

  it("awaiting-input + task.started → working + subsequent task.blocked fires CREW BLOCKED (#183)", async () => {
    // Same fix path for crews that went idle (awaiting-input) before captain replied.
    const store = createStore(dir);
    store.put(rec("t-idle", { state: "awaiting-input" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t-idle" } });
    expect(store.get("p", "t-idle")?.state).toBe("working");
    await d.handle({ kind: "event", project: "p", event: { type: "task.blocked", id: "t-idle", reason: "r", question: "a prompt" } });
    expect(calls.length).toBe(1);
    expect(calls[0].message).toContain("CREW BLOCKED");
  });
});

// ── Issue #225: hard crew task-timeout ───────────────────────────────────────
// A per-task wall-clock ceiling distinct from the 24h interactive heartbeat
// budget. A crew can keep heartbeating (state 'working', never 'stalled') yet
// be stuck on one task for hours — nothing catches that today. This does.
// DETECT-ONLY: fires a CREW TIMEOUT notify push via the existing notify hook.
// Deduped: fires ONCE per overrun, not on every sweep.
describe("sweep: task-timeout (#225)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-d-timeout-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("fires CREW TIMEOUT when task wall-clock exceeds ceiling while heartbeat is fresh", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    // createdAt=0, now=2000, ceiling=1000 → age 2000ms > ceiling
    // lastHeartbeat=1990 → heartbeat age 10ms < 24h budget → NOT stalled: proves
    // this catches the heartbeating-but-stuck scenario the stall watchdog misses
    store.put(rec("t225a", {
      state: "working", mode: "headless", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toMatch(/CREW TIMEOUT/);
  });

  it("#664: a task 20h old whose working stretch just started is NOT cancelled", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    const age20h = 20 * 3_600_000;
    const now = age20h;
    // createdAt is 0 (20h ago)
    // ceiling is 8h (8 * 3_600_000)
    // workingStretchStartedAt is now - 1h (just started 1h ago)
    store.put(rec("t664a", {
      state: "working", createdAt: 0, workingStretchStartedAt: now - 3_600_000,
      lastHeartbeat: now - 1000, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => now, taskTimeoutMs: 8 * 3_600_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(0);
    expect(store.get("p", "t664a")?.state).toBe("working");
  });

  it("#664: a task wedged past the ceiling in one stretch IS still cancelled", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    const age20h = 20 * 3_600_000;
    const now = age20h;
    // createdAt is 0 (20h ago)
    // ceiling is 8h
    // workingStretchStartedAt is now - 10h (stuck for 10h)
    store.put(rec("t664b", {
      state: "working", mode: "headless", createdAt: 0, workingStretchStartedAt: now - 10 * 3_600_000,
      lastHeartbeat: now - 1000, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => now, taskTimeoutMs: 8 * 3_600_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(1);
    expect(store.get("p", "t664b")?.state).toBe("cancelled");
  });

  it("escalation message names the crew and the full task id", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("t225b", {
      state: "working", mode: "headless", name: "my-crew", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toContain("my-crew");
    expect(calls[0].message).toContain("t225b");
  });

  it("fires ONLY ONCE across multiple sweeps (dedup)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("t225c", {
      state: "working", mode: "headless", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    await d.sweep();
    await d.sweep();
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(1);
  });

  it("does NOT fire when task wall-clock is within the ceiling", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    // createdAt=0, now=500, ceiling=1000 → age 500ms < ceiling → no fire
    store.put(rec("t225d", {
      state: "working", createdAt: 0,
      lastHeartbeat: 490, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => 500, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(0);
  });

  it("does NOT fire for terminal tasks regardless of age", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("t225e", { state: "done", createdAt: 0, resultRef: "/r", heartbeatBudgetMs: 86_400_000 }));
    store.put(rec("t225e2", { state: "failed", createdAt: 0, error: "x", heartbeatBudgetMs: 86_400_000 }));
    store.put(rec("t225e3", { state: "cancelled", createdAt: 0, heartbeatBudgetMs: 86_400_000 }));
    const d = createDaemon({ store, now: () => 9_999_999, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(0);
  });

  it("uses DEFAULT_TASK_TIMEOUT_MS (8h) when taskTimeoutMs is not configured", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    const NINE_HOURS = 9 * 60 * 60 * 1000;
    store.put(rec("t225f", {
      state: "working", mode: "headless", createdAt: 0,
      lastHeartbeat: NINE_HOURS - 100, heartbeatBudgetMs: 86_400_000,
    }));
    // No taskTimeoutMs → should use 8h default; 9h age exceeds it
    const d = createDaemon({ store, now: () => NINE_HOURS, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(1);
  });

  it("does NOT fire when no notify hook is wired (safe no-op)", async () => {
    const store = createStore(dir);
    store.put(rec("t225g", {
      state: "working", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    // No notify dep — must not throw
    const d = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000 });
    await expect(d.sweep()).resolves.toBeUndefined();
  });

  // ── #225 root-fix: terminate-on-timeout (Fix C) ──────────────────────────────

  it("timeout terminates task record (state=cancelled, lastEvent=sweep.task-timeout)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("t225h", {
      state: "working", mode: "headless", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toMatch(/CREW TIMEOUT/);
    const r = store.get("p", "t225h");
    expect(r?.state).toBe("cancelled");
    expect(r?.lastEvent).toBe("sweep.task-timeout");
  });

  it("timeout message shows original state, not 'cancelled' (Fix C note 1)", async () => {
    // #595: 'awaiting-input' is now ceiling-exempt (see below), so this uses
    // 'stalled' — still subject to the wall-clock ceiling — to keep exercising
    // the original "message shows pre-cancellation state" behavior.
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("t225i", {
      state: "stalled", mode: "headless", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    expect(calls[0].message).toContain("stalled");
    expect(calls[0].message).not.toContain("state: cancelled");
  });

  it("flood proof: fresh daemon over same store never re-fires (Fix C persistent dedup)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    const notify = async (a: any) => { calls.push(a); };
    store.put(rec("t225j", {
      state: "working", mode: "headless", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));

    const d1 = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000, notify });
    await d1.sweep();
    const timeoutCalls = () => calls.filter((c) => c.message.includes("CREW TIMEOUT")).length;
    expect(timeoutCalls()).toBe(1);

    // Second sweep on same daemon: task is terminal, no re-fire
    await d1.sweep();
    expect(timeoutCalls()).toBe(1);

    // Fresh daemon, same store, empty in-memory state — this is the flood scenario.
    // Terminal state in the store is the persistent dedup: must still be exactly 1.
    const d2 = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000, notify });
    await d2.sweep();
    expect(timeoutCalls()).toBe(1);
  });

  // ── #378 regression: zombie resurrection ────────────────────────────────────
  // A timed-out interactive task with a hung pendingTool would have evaluateStall
  // operate on the stale `r` (still 'working'), clobbering the just-written
  // 'cancelled' state back to 'stalled'. This caused infinite CREW TIMEOUT re-fire.
  it("#378: timeout-cancelled state is NOT clobbered by evaluateStall on the same sweep", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    const TOOL_STALL_BUDGET_MS = 10 * 60 * 1000;
    // createdAt=0, now=2000, ceiling=1000 → age 2000ms > ceiling (triggers timeout)
    // pendingTool.since = 2000 - (TOOL_STALL_BUDGET_MS + 1000) → hung > tool-stall budget
    // → without the fix, evaluateStall would return state='stalled' and clobber 'cancelled'
    const now = 2000;
    store.put(rec("t378a", {
      state: "working", mode: "interactive", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
      pendingTool: { name: "Bash", since: now - TOOL_STALL_BUDGET_MS - 1000 },
    }));
    // #1112 D11: only a gone surface still cancels an interactive crew on timeout.
    const d = createDaemon({ store, now: () => now, taskTimeoutMs: 1_000, isSurfaceAlive: async () => "gone" as const, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    // Terminal state must survive — evaluateStall must not clobber it
    const r = store.get("p", "t378a");
    expect(r?.state).toBe("cancelled");
    expect(r?.lastEvent).toBe("sweep.task-timeout");
  });

  it("#378: second sweep on a timeout-cancelled task fires CREW TIMEOUT exactly once total", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    const TOOL_STALL_BUDGET_MS = 10 * 60 * 1000;
    const now = 2000;
    store.put(rec("t378b", {
      state: "working", mode: "headless", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
      pendingTool: { name: "Bash", since: now - TOOL_STALL_BUDGET_MS - 1000 },
    }));
    const d = createDaemon({ store, now: () => now, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    await d.sweep(); // second sweep — must see cancelled, skip entirely
    const timeoutCalls = calls.filter((c) => c.message.includes("CREW TIMEOUT")).length;
    expect(timeoutCalls).toBe(1);
    expect(store.get("p", "t378b")?.state).toBe("cancelled");
  });

  // ── #629: task-timeout must not cancel a crew awaiting captain review ────────
  // Live evidence: task ce3113f0 (ctx-budget crew) entered 'review' at
  // 2026-07-28T16:41:48Z, still correctly idle awaiting `crew approve`, and was
  // cancelled by this exact ceiling at 2026-07-29T01:56:02Z ("CREW TIMEOUT ...
  // wall-clock exceeded 8h ... state: review") — permanently closing the
  // approve path (no push, no PR, no terminal DONE). 'review' (like 'blocked')
  // is a sticky attention state awaiting a human decision with no natural time
  // bound; the wall-clock ceiling exists to catch a crew stuck actually
  // WORKING, not one that already finished and is correctly waiting.
  it("does NOT cancel a task sitting in 'review' past the ceiling (#629)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("t629a", {
      state: "review", reviewNote: "ready for review", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    const r = store.get("p", "t629a");
    expect(r?.state).toBe("review");
    expect(r?.lastEvent).not.toBe("sweep.task-timeout");
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(0);
  });

  it("does NOT cancel a task sitting in 'blocked' past the ceiling (same sticky-attention family as #629)", async () => {
    const store = createStore(dir);
    store.put(rec("t629b", {
      state: "blocked", question: "which env?", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000 });
    await d.sweep();
    expect(store.get("p", "t629b")?.state).toBe("blocked");
  });

  it("still cancels a task genuinely stuck 'working' past the ceiling (#629 does not regress #225)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("t629c", {
      state: "working", mode: "headless", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({ store, now: () => 2000, taskTimeoutMs: 1_000, notify: async (a) => { calls.push(a); } });
    await d.sweep();
    const r = store.get("p", "t629c");
    expect(r?.state).toBe("cancelled");
    expect(r?.lastEvent).toBe("sweep.task-timeout");
  });

  it("a 'review' task with a gone surface is still reaped (#599 liveness reap is unaffected by the #629 ceiling exemption)", async () => {
    const store = createStore(dir);
    store.put(rec("t629d", {
      state: "review", mode: "interactive", reviewNote: "n", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({
      store, now: () => 2000, taskTimeoutMs: 1_000,
      isSurfaceAlive: async () => "gone" as const,
    });
    await d.sweep();
    const r = store.get("p", "t629d");
    expect(r?.state).toBe("cancelled");
    expect(r?.lastEvent).toBe("sweep.surface-gone");
  });

  // #595: a crew that finished its turn and is sitting in 'awaiting-input'
  // (waiting on the captain's next instruction) has no natural time bound —
  // same reasoning #629 already applies to blocked/review. Without this
  // exemption the wall-clock ceiling alone terminalizes a healthy, live crew
  // that is simply waiting on a human, exactly the reported #595 defect.
  it("does NOT cancel a task sitting in 'awaiting-input' past the ceiling with a live surface (#595)", async () => {
    const store = createStore(dir);
    store.put(rec("t595a", {
      state: "awaiting-input", mode: "interactive", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({
      store, now: () => 2000, taskTimeoutMs: 1_000,
      isSurfaceAlive: async () => "alive" as const,
    });
    await d.sweep();
    expect(store.get("p", "t595a")?.state).toBe("awaiting-input");
  });

  // The ceiling exemption must not blind the SEPARATE liveness reap: a dead
  // surface sitting in awaiting-input is still cleaned up, just via
  // sweep.surface-gone instead of the wall-clock sweep.task-timeout (#595).
  it("an 'awaiting-input' task with a gone surface is still reaped past the ceiling (#595)", async () => {
    const store = createStore(dir);
    store.put(rec("t595b", {
      state: "awaiting-input", mode: "interactive", createdAt: 0,
      lastHeartbeat: 1990, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({
      store, now: () => 2000, taskTimeoutMs: 1_000,
      isSurfaceAlive: async () => "gone" as const,
    });
    await d.sweep();
    const r = store.get("p", "t595b");
    expect(r?.state).toBe("cancelled");
    expect(r?.lastEvent).toBe("sweep.surface-gone");
  });
});

// ── Issue #87: socket-boundary schema validation ──────────────────────────────

describe("daemon handle() socket-boundary validation (#87)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-val-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("handle() rejects completely unknown request kind with a clear structured error", async () => {
    const store = createStore(dir);
    const d = createDaemon({ store, now: () => 1000 });
    await expect(
      d.handle({ kind: "UNKNOWN_KIND_INJECTED_BY_ROGUE_CLIENT" } as any),
    ).rejects.toThrow(/unknown.*kind|unhandled.*kind/i);
  });

  it("handle() rejects unknown event type with a clear validation error — NOT a store corruption (#87)", async () => {
    const store = createStore(dir);
    const task = rec("t-validate", { state: "working" });
    store.put(task);
    const d = createDaemon({ store, now: () => 2000 });
    await expect(
      d.handle({
        kind: "event",
        project: "p",
        event: { type: "future.unknown.event.from.wire", id: "t-validate" } as any,
      }),
    ).rejects.toThrow(/unknown.*event.*type|event.*type.*unknown/i);
    // The store record must be UNCHANGED — no corruption from reduce() returning undefined.
    expect(store.get("p", "t-validate")?.state).toBe("working");
  });
});

// ── Issue #246: cross-project delegation report-back ──────────────────────────

describe("daemon report-back on settle with originProject (#246)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-246-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function rec246(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
    return {
      id, project: "projB", provider: "claude", mode: "interactive",
      state: "working", task: "t", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
      originProject: "projA",
      ...overrides,
    };
  }

  it("fires notify to origin project when task transitions to done", async () => {
    const store = createStore(dir);
    const calls: Array<{ project: string; message: string }> = [];
    const notify = vi.fn(async (a: { project: string; message: string }) => { calls.push(a); });
    store.put(rec246("t-done"));
    const d = createDaemon({ store, now: () => 2000, notify });

    await d.handle({ kind: "event", project: "projB", event: { type: "task.done", id: "t-done", resultRef: "/tmp/r" } });

    const originCalls = calls.filter((c) => c.project === "projA");
    expect(originCalls.length).toBe(1);
    expect(originCalls[0].message).toMatch(/projB.*done|delegat/i);
    expect(originCalls[0].message).toContain("taskId: t-done");
  });

  it("fires notify to origin project when task transitions to blocked", async () => {
    const store = createStore(dir);
    const calls: Array<{ project: string; message: string }> = [];
    const notify = vi.fn(async (a: { project: string; message: string }) => { calls.push(a); });
    store.put(rec246("t-blocked"));
    const d = createDaemon({ store, now: () => 2000, notify });

    await d.handle({ kind: "event", project: "projB", event: { type: "task.blocked", id: "t-blocked", reason: "stuck", question: "help" } });

    const originCalls = calls.filter((c) => c.project === "projA");
    expect(originCalls.length).toBe(1);
    expect(originCalls[0].message).toMatch(/blocked|stuck/i);
  });

  it("fires notify to origin project when task transitions to failed", async () => {
    const store = createStore(dir);
    const calls: Array<{ project: string; message: string }> = [];
    const notify = vi.fn(async (a: { project: string; message: string }) => { calls.push(a); });
    store.put(rec246("t-failed"));
    const d = createDaemon({ store, now: () => 2000, notify });

    await d.handle({ kind: "event", project: "projB", event: { type: "task.failed", id: "t-failed", error: "oops" } });

    const originCalls = calls.filter((c) => c.project === "projA");
    expect(originCalls.length).toBe(1);
    expect(originCalls[0].message).toMatch(/failed|oops/i);
  });

  it("does NOT fire report-back when task has no originProject", async () => {
    const store = createStore(dir);
    const calls: Array<{ project: string; message: string }> = [];
    const notify = vi.fn(async (a: { project: string; message: string }) => { calls.push(a); });
    store.put(rec246("t-no-origin", { originProject: undefined }));
    const d = createDaemon({ store, now: () => 2000, notify });

    await d.handle({ kind: "event", project: "projB", event: { type: "task.done", id: "t-no-origin", resultRef: "/tmp/r" } });

    const originCalls = calls.filter((c) => c.project === "projA");
    expect(originCalls.length).toBe(0);
  });

  it("does NOT fire report-back when task settles but originProject equals project (self-delegation no-op)", async () => {
    const store = createStore(dir);
    const calls: Array<{ project: string; message: string }> = [];
    const notify = vi.fn(async (a: { project: string; message: string }) => { calls.push(a); });
    store.put(rec246("t-self", { originProject: "projB" })); // same as project
    const d = createDaemon({ store, now: () => 2000, notify });

    await d.handle({ kind: "event", project: "projB", event: { type: "task.done", id: "t-self", resultRef: "/tmp/r" } });

    // Exactly 1 notify call: the normal CREW DONE (no extra report-back since
    // originProject === project).
    expect(calls.length).toBe(1);
    expect(calls[0].project).toBe("projB");
  });

  it("fires notify to origin project on stall (sweep-synthetic)", async () => {
    const store = createStore(dir);
    const calls: Array<{ project: string; message: string }> = [];
    const notify = vi.fn(async (a: { project: string; message: string }) => { calls.push(a); });
    store.put(rec246("t-stall", { state: "working", lastHeartbeat: 0, heartbeatBudgetMs: 100, mode: "headless" }));
    const d = createDaemon({ store, now: () => 2000, notify });

    await d.sweep();

    const originCalls = calls.filter((c) => c.project === "projA");
    expect(originCalls.length).toBe(1);
    expect(originCalls[0].message).toMatch(/stall|no heartbeat/i);
  });

  it("dispatched task with originProject notifies B (target) mailbox with delegation message", async () => {
    const store = createStore(dir);
    const calls: Array<{ project: string; message: string }> = [];
    const notify = vi.fn(async (a: { project: string; message: string }) => { calls.push(a); });
    const d = createDaemon({ store, now: () => 2000, notify });

    await d.handle({
      kind: "dispatch",
      record: rec246("t-deleg", { state: "submitted", project: "projB", originProject: "projA" }),
    });

    const bCalls = calls.filter((c) => c.project === "projB");
    expect(bCalls.length).toBe(1);
    expect(bCalls[0].message).toMatch(/cross.project|projA/i);
  });
});

// ── Issue #1195: cross-project dispatch launches in the target project ───────
describe("cross-project dispatch launches like a local dispatch (#1195)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-1195-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function deleg(id: string, overrides: Partial<TaskRecord> = {}): TaskRecord {
    return {
      id, project: "projB", provider: "claude", mode: "headless",
      state: "submitted", task: "do the thing", cwd: "/projects/b", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "dispatch", heartbeatBudgetMs: 300000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
      originProject: "projA",
      ...overrides,
    };
  }

  it("headless: launches the crew in B with B's cwd instead of only notifying", async () => {
    const store = createStore(dir);
    const launched: TaskRecord[] = [];
    const d = createDaemon({ store, now: () => 2, notify: vi.fn(), launchHeadless: async (r) => { launched.push(r); } });
    await d.handle({ kind: "dispatch", record: deleg("x-headless") });
    expect(launched.map((r) => r.id)).toEqual(["x-headless"]);
    expect(launched[0].cwd).toBe("/projects/b");
    expect(launched[0].originProject).toBe("projA");
  });

  it("interactive: runs launchInteractive (task moves out of submitted)", async () => {
    const store = createStore(dir);
    const launched: string[] = [];
    const d = createDaemon({ store, now: () => 2, notify: vi.fn(), launchInteractive: async (r) => { launched.push(r.id); } });
    await d.handle({ kind: "dispatch", record: deleg("x-inter", { mode: "interactive", name: "fix-docs" }) });
    expect(launched).toEqual(["x-inter"]);
  });

  it("B's captain is told who asked, the task id and the crew name", async () => {
    const store = createStore(dir);
    const calls: Array<{ project: string; message: string }> = [];
    const d = createDaemon({
      store, now: () => 2, launchInteractive: async () => {},
      notify: (async (a: { project: string; message: string }) => { calls.push(a); }) as any,
    });
    await d.handle({ kind: "dispatch", record: deleg("abcdef1234", { mode: "interactive", name: "fix-docs" }) });
    const b = calls.filter((c) => c.project === "projB");
    expect(b).toHaveLength(1);
    expect(b[0].message).toContain("projA");
    expect(b[0].message).toContain("abcdef12");
    expect(b[0].message).toContain("fix-docs");
    expect(b[0].message).toContain("do the thing");
    expect(calls.filter((c) => c.project === "projA")).toHaveLength(0);
  });

  it("a launch error settles the task failed and reports back to the origin", async () => {
    const store = createStore(dir);
    const calls: Array<{ project: string; message: string }> = [];
    const d = createDaemon({
      store, now: () => 2,
      launchHeadless: async () => { throw new Error("no adapter"); },
      notify: (async (a: { project: string; message: string }) => { calls.push(a); }) as any,
    });
    await d.handle({ kind: "dispatch", record: deleg("x-fail") });
    await new Promise((r) => setTimeout(r, 0));
    expect(store.get("projB", "x-fail")?.state).toBe("failed");
    const a = calls.filter((c) => c.project === "projA");
    expect(a).toHaveLength(1);
    expect(a[0].message).toMatch(/failed.*no adapter/);
  });

  it("reconcile keeps a launched dispatched headless task whose pid is alive", async () => {
    const store = createStore(dir);
    store.put(deleg("x-live", { state: "working", pid: 4242 }));
    const d = createDaemon({ store, now: () => 2, isPidAlive: (pid) => pid === 4242 });
    await d.reconcile();
    expect(store.get("projB", "x-live")?.state).toBe("working");
  });
});

// ── Issue #378: crewTag helper (notification tag disambiguation) ────────────
describe("crewTag (#378)", () => {
  it("named record includes name and short id", () => {
    const r: TaskRecord = {
      id: "abc123def456", project: "p", provider: "claude", mode: "interactive",
      state: "working", name: "my-crew", task: "t", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
    };
    const tag = crewTag(r);
    expect(tag).toBe("[claude/my-crew · abc123de]");
  });

  it("unnamed record includes short id only", () => {
    const r: TaskRecord = {
      id: "abc123def456", project: "p", provider: "opencode", mode: "interactive",
      state: "done", task: "t", createdAt: 1, lastHeartbeat: 1,
      lastEvent: "", resultRef: "/r", heartbeatBudgetMs: 1000,
      attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
    };
    const tag = crewTag(r);
    expect(tag).toBe("[opencode/abc123de]");
  });
});

// ── Issue #457: auto-prune terminal records (keep last K per project) ─────────

describe("sweep: terminal record overflow prune (#457)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-prune-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("keeps the most-recent K terminal records when count exceeds the limit", async () => {
    const store = createStore(dir);
    const NOW = 1_000_000_000;
    // Create 22 terminal records with staggered lastHeartbeat values — all recent
    // (within minutes of NOW) so the 7-day TTL does NOT eat them; only the
    // overflow prune should act.
    for (let i = 0; i < 22; i++) {
      store.put(rec(`term-${String(i).padStart(2, "0")}`, {
        state: "done", resultRef: "/r",
        lastHeartbeat: NOW - 600_000 + i * 1000, // oldest: -600s, newest: -578s
        heartbeatBudgetMs: 86_400_000,
        createdAt: NOW - 600_000, // 10 min ago, well within any TTL
      }));
    }
    const d = createDaemon({ store, now: () => NOW, taskTimeoutMs: 999_999_999 });
    await d.sweep();
    const remaining = store.list("p").filter((r) => r.state === "done");
    // Should keep exactly 20 (the default TERMINAL_RECORD_KEEP_PER_PROJECT)
    expect(remaining.length).toBe(20);
    // The 2 oldest (term-00 and term-01) should be gone
    expect(store.get("p", "term-00")).toBeUndefined();
    expect(store.get("p", "term-01")).toBeUndefined();
    // The most recent (term-21) should remain
    expect(store.get("p", "term-21")).toBeDefined();
  });

  it("does NOT prune when terminal count is at or below the limit", async () => {
    const store = createStore(dir);
    const NOW = 1_000_000_000;
    for (let i = 0; i < 20; i++) {
      store.put(rec(`term-${i}`, {
        state: "cancelled", lastHeartbeat: NOW - 600_000 + i * 1000,
        heartbeatBudgetMs: 86_400_000, createdAt: NOW - 600_000,
      }));
    }
    const d = createDaemon({ store, now: () => NOW, taskTimeoutMs: 999_999_999 });
    await d.sweep();
    expect(store.list("p").length).toBe(20);
  });

  it("never prunes non-terminal records regardless of count", async () => {
    const store = createStore(dir);
    const NOW = 1_000_000_000;
    for (let i = 0; i < 25; i++) {
      store.put(rec(`live-${i}`, {
        state: "working", lastHeartbeat: NOW - 600_000 + i * 1000,
        heartbeatBudgetMs: 86_400_000, createdAt: NOW - 600_000,
        mode: "headless",
      }));
    }
    const d = createDaemon({ store, now: () => NOW, taskTimeoutMs: 999_999_999 });
    await d.sweep();
    expect(store.list("p").length).toBe(25);
  });

  it("prunes per-project independently — overflow in one project does not affect another", async () => {
    const store = createStore(dir);
    const NOW = 1_000_000_000;
    // proj A: 22 terminal records (2 should be pruned)
    for (let i = 0; i < 22; i++) {
      store.put(rec(`a-${i}`, {
        project: "projA", state: "done", resultRef: "/r",
        lastHeartbeat: NOW - 600_000 + i * 1000, heartbeatBudgetMs: 86_400_000, createdAt: NOW - 600_000,
      }));
    }
    // proj B: 5 terminal records (none should be pruned)
    for (let i = 0; i < 5; i++) {
      store.put(rec(`b-${i}`, {
        project: "projB", state: "done", resultRef: "/r",
        lastHeartbeat: NOW - 600_000 + i * 1000, heartbeatBudgetMs: 86_400_000, createdAt: NOW - 600_000,
      }));
    }
    const d = createDaemon({ store, now: () => NOW, taskTimeoutMs: 999_999_999 });
    await d.sweep();
    expect(store.list("projA").filter((r) => r.state === "done").length).toBe(20);
    expect(store.list("projB").filter((r) => r.state === "done").length).toBe(5);
  });
});

// ── Issue #457: suppress ghost CREW TIMEOUT when surface is gone ────────────

describe("sweep: operatorHold nudge (#649)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-daemon-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  it("handles crew.takeover.started and crew.takeover.ended without throwing unknown event type", async () => {
    const store = createStore(dir);
    store.put(rec("t1", { state: "working" }));
    const d = createDaemon({ store, now: () => 2000 });
    
    await expect(
      d.handle({ kind: "event", project: "p", event: { type: "crew.takeover.started", id: "t1" } })
    ).resolves.not.toThrow();

    const afterStart = store.get("p", "t1")!;
    expect(afterStart.operatorHold).toBeDefined();

    await expect(
      d.handle({ kind: "event", project: "p", event: { type: "crew.takeover.ended", id: "t1" } })
    ).resolves.not.toThrow();

    const afterEnd = store.get("p", "t1")!;
    expect(afterEnd.operatorHold).toBeUndefined();
  });

  it("never auto-releases a takeover, however old", async () => {
    const store = createStore(dir);
    const ancient = rec("t1", { state: "done", operatorHold: { since: 0 } });
    store.put(ancient);
    const d = createDaemon({ store, now: () => 1000 * 60 * 60 * 24 * 6 }); // 6 days
    await d.sweep();
    const after = store.get("p", "t1")!;
    expect(after.operatorHold).toBeDefined();
    expect(after.operatorHold?.since).toBe(0);
  });

  it("nudges once past the threshold, stamps lastNudgeAt, and does not re-nudge before the interval", async () => {
    const store = createStore(dir);
    const held = rec("t1", { state: "done", operatorHold: { since: 1000 }, firstTurnConfirmedAt: 1000 });
    store.put(held);
    const calls: any[] = [];
    const d = createDaemon({ 
      store, 
      now: () => 1000 + 7 * 3600000, // 7h (past 6h default threshold)
      notify: async (a) => { calls.push(a); },
      takeoverNudgeHours: 6
    });

    await d.sweep();
    expect(calls.length).toBe(1);
    expect(calls[0].message).toMatch(/CREW HELD-LONG.*held 7h/);

    const afterFirst = store.get("p", "t1")!;
    expect(afterFirst.operatorHold?.lastNudgeAt).toBe(1000 + 7 * 3600000);

    // Second sweep before interval
    const d2 = createDaemon({ 
      store, 
      now: () => 1000 + 10 * 3600000, // 10h (only 3h since last nudge)
      notify: async (a) => { calls.push(a); },
      takeoverNudgeHours: 6
    });
    await d2.sweep();
    expect(calls.length).toBe(1); // No new nudges
  });

  it("re-nudges after the interval elapses again", async () => {
    const store = createStore(dir);
    const held = rec("t1", { state: "done", operatorHold: { since: 1000, lastNudgeAt: 1000 + 7 * 3600000 }, firstTurnConfirmedAt: 1000 });
    store.put(held);
    const calls: any[] = [];
    const d = createDaemon({ 
      store, 
      now: () => 1000 + 14 * 3600000, // 14h (7h since last nudge)
      notify: async (a) => { calls.push(a); },
      takeoverNudgeHours: 6
    });

    await d.sweep();
    expect(calls.length).toBe(1);
    expect(calls[0].message).toMatch(/CREW HELD-LONG.*held 14h/);
  });
});

describe("sweep: ghost CREW TIMEOUT suppression (#457)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-ghost-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("interactive task with GONE surface: task is cancelled but notify is NOT called (silent)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("ghost-gone", {
      mode: "interactive", state: "awaiting-input",
      createdAt: 0, lastHeartbeat: 1000, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({
      store, now: () => 2000, taskTimeoutMs: 1_000,
      isSurfaceAlive: async () => "gone",
      notify: async (a) => { calls.push(a); },
    });
    await d.sweep();
    expect(store.get("p", "ghost-gone")?.state).toBe("cancelled");
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(0);
  });

  // #1112 (spec D11): a live (or unverifiable) crew is never cancelled by the clock — CREW OVERTIME instead.
  it("interactive task with ALIVE surface: NOT cancelled; CREW OVERTIME is notified", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("ghost-alive", {
      mode: "interactive", state: "working",
      createdAt: 0, lastHeartbeat: 1000, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({
      store, now: () => 2000, taskTimeoutMs: 1_000,
      isSurfaceAlive: async () => "alive",
      notify: async (a) => { calls.push(a); },
    });
    await d.sweep();
    expect(store.get("p", "ghost-alive")?.state).toBe("working");
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(0);
    expect(calls.filter((c) => c.message.includes("CREW OVERTIME"))).toHaveLength(1);
  });

  it("interactive task with UNKNOWN surface liveness: NOT cancelled; CREW OVERTIME is notified (conservative)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("ghost-unknown", {
      mode: "interactive", state: "working",
      createdAt: 0, lastHeartbeat: 1000, heartbeatBudgetMs: 86_400_000,
    }));
    const d = createDaemon({
      store, now: () => 2000, taskTimeoutMs: 1_000,
      isSurfaceAlive: async () => "unknown",
      notify: async (a) => { calls.push(a); },
    });
    await d.sweep();
    expect(store.get("p", "ghost-unknown")?.state).toBe("working");
    expect(calls.filter((c) => c.message.includes("CREW OVERTIME"))).toHaveLength(1);
  });

  it("HEADLESS task: notify IS called regardless of isSurfaceAlive (headless has no cmux surface)", async () => {
    const store = createStore(dir);
    const calls: any[] = [];
    store.put(rec("ghost-headless", {
      mode: "headless", state: "working",
      createdAt: 0, lastHeartbeat: 1000, heartbeatBudgetMs: 86_400_000,
    }));
    // isSurfaceAlive returns "gone" — should be ignored for headless
    const d = createDaemon({
      store, now: () => 2000, taskTimeoutMs: 1_000,
      isSurfaceAlive: async () => "gone",
      notify: async (a) => { calls.push(a); },
    });
    await d.sweep();
    expect(store.get("p", "ghost-headless")?.state).toBe("cancelled");
    expect(calls.filter((c) => c.message.includes("CREW TIMEOUT"))).toHaveLength(1);
  });
});

// ── Issue #457: purge request kind ──────────────────────────────────────────
describe("purge (#378)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-purge-")); });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("purge a terminal record succeeds and record is gone", async () => {
    const store = createStore(dir);
    store.put(rec("p-term", { state: "done", resultRef: "/r" }));
    const d = createDaemon({ store, now: () => 2000 });
    const r = await d.handle({ kind: "purge", project: "p", id: "p-term" });
    expect((r as TaskRecord).id).toBe("p-term");
    expect(store.get("p", "p-term")).toBeUndefined();
  });

  it("purge a non-terminal record without force errors", async () => {
    const store = createStore(dir);
    store.put(rec("p-live", { state: "working" }));
    const d = createDaemon({ store, now: () => 2000 });
    await expect(
      d.handle({ kind: "purge", project: "p", id: "p-live" }),
    ).rejects.toThrow(/not terminal/i);
    expect(store.get("p", "p-live")?.state).toBe("working");
  });

  it("purge a non-terminal record with force succeeds", async () => {
    const store = createStore(dir);
    store.put(rec("p-force", { state: "working" }));
    const d = createDaemon({ store, now: () => 2000 });
    const r = await d.handle({ kind: "purge", project: "p", id: "p-force", force: true });
    expect((r as TaskRecord).id).toBe("p-force");
    expect(store.get("p", "p-force")).toBeUndefined();
  });

  it("purge an unknown task errors", async () => {
    const store = createStore(dir);
    const d = createDaemon({ store, now: () => 2000 });
    await expect(
      d.handle({ kind: "purge", project: "p", id: "no-such-id" }),
    ).rejects.toThrow(/unknown/i);
  });
});

// ── Bug #857: a crew stuck in 'blocked' never re-notifies ─────────────────────
// Two gaps: (1) a SECOND question while already blocked hit the "same state"
// guard in firePush and was silently dropped; (2) a crew that STAYS blocked
// had no re-nudge at all. B1 fires a fresh push when the question differs (a
// literally-identical repeat stays suppressed per #174); B2 emits exactly one
// reminder per blocked episode once it outlives the threshold.
describe("daemon – blocked re-notification (#857)", () => {
  let dir: string;
  beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "cp-d-renotify-")); });
  afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

  // B1: a DIFFERENT question on a second approval.requested must notify.
  it("a DIFFERENT question on a second approval.requested fires a fresh CREW BLOCKED (#857 B1)", async () => {
    const store = createStore(dir);
    store.put(rec("t-q1", { state: "blocked", question: "first question?" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.approval.requested", id: "t-q1", requestId: 1, question: "second question?", kind: "bash" } });
    expect(store.get("p", "t-q1")?.state).toBe("blocked");
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toContain("CREW BLOCKED");
    expect(calls[0].message).toContain("second question?");
  });

  // #1100: the crew's own second task.blocked with a different question is delivered; the state stays blocked.
  it("a DIFFERENT question on a repeated EXPLICIT task.blocked fires a fresh CREW BLOCKED (#1100)", async () => {
    const store = createStore(dir);
    store.put(rec("t-q4", { state: "blocked", question: "first question?" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.blocked", id: "t-q4", reason: "crew signaled blocked", question: "second question?" } });
    expect(store.get("p", "t-q4")?.state).toBe("blocked");
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toContain("second question?");
  });

  it("the SAME explicit question stays suppressed, and auto-detect/permission echoes never replace a block's text (#1100, #174)", async () => {
    const store = createStore(dir);
    store.put(rec("t-q5", { state: "blocked", question: "same?" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.blocked", id: "t-q5", reason: "crew signaled blocked", question: "same?" } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.blocked", id: "t-q5", reason: "crew asked a question (auto-detected)", question: "worded differently?" } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.blocked", id: "t-q5", reason: "perm", question: "Claude needs permission to run Bash", permission: true } });
    expect(calls).toHaveLength(0);
    expect(store.get("p", "t-q5")?.question).toBe("same?");
  });

  // B1: the SAME question re-emitted is still a no-op (#174 preserved).
  it("the SAME question re-emitted stays suppressed — no duplicate (#174 preserved)", async () => {
    const store = createStore(dir);
    store.put(rec("t-q2", { state: "blocked", question: "same?" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.approval.requested", id: "t-q2", requestId: 2, question: "same?", kind: "bash" } });
    expect(calls).toHaveLength(0);
  });

  // B1: same guard for the input.requested variant.
  it("a DIFFERENT question on task.input.requested also fires a fresh CREW BLOCKED (#857 B1)", async () => {
    const store = createStore(dir);
    store.put(rec("t-q3", { state: "blocked", question: "old?" }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 2000, notify: async (a) => { calls.push(a); } });
    await d.handle({ kind: "event", project: "p", event: { type: "task.input.requested", id: "t-q3", requestId: 3, question: "new?" } });
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toContain("new?");
  });

  // B2: one reminder once the episode outlives the threshold, then silence.
  it("a crew blocked past the threshold gets exactly one re-nudge reminder (#857 B2)", async () => {
    const store = createStore(dir);
    store.put(rec("t-nudge", { state: "blocked", question: "which env?", lastHeartbeat: 0, heartbeatBudgetMs: 86_400_000 }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 31 * 60_000, notify: async (a) => { calls.push(a); }, blockedRenudgeMs: 30 * 60_000 });
    await d.sweep();
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toContain("CREW BLOCKED REMINDER");
    expect(calls[0].message).toContain("which env?");
    expect(calls[0].message).toMatch(/reminder/i);
    // Second sweep — no spam.
    calls.length = 0;
    await d.sweep();
    expect(calls).toHaveLength(0);
  });

  it("does not re-nudge a blocked crew still within the threshold (#857 B2)", async () => {
    const store = createStore(dir);
    store.put(rec("t-nudge2", { state: "blocked", question: "q?", lastHeartbeat: 0, heartbeatBudgetMs: 86_400_000 }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 5 * 60_000, notify: async (a) => { calls.push(a); }, blockedRenudgeMs: 30 * 60_000 });
    await d.sweep();
    expect(calls).toHaveLength(0);
  });

  it("a new blocked episode re-nudges after the previous one is answered (#857 B2 reset)", async () => {
    const store = createStore(dir);
    store.put(rec("t-ep", { state: "blocked", question: "q1?", lastHeartbeat: 0, heartbeatBudgetMs: 86_400_000 }));
    const calls: any[] = [];
    const clock = { t: 31 * 60_000 };
    const d = createDaemon({ store, now: () => clock.t, notify: async (a) => { calls.push(a); }, blockedRenudgeMs: 30 * 60_000 });
    await d.sweep();
    expect(calls).toHaveLength(1);
    // Captain answers → working (leaves the blocked episode).
    await d.handle({ kind: "event", project: "p", event: { type: "task.started", id: "t-ep" } });
    // Crew blocks again later.
    await d.handle({ kind: "event", project: "p", event: { type: "task.approval.requested", id: "t-ep", requestId: 4, question: "q2?", kind: "bash" } });
    calls.length = 0;
    clock.t += 31 * 60_000;
    await d.sweep();
    expect(calls).toHaveLength(1);
    expect(calls[0].message).toContain("CREW BLOCKED REMINDER");
  });

  it("does not re-nudge while the operator holds the crew (#649 stays authoritative)", async () => {
    const store = createStore(dir);
    store.put(rec("t-hold", {
      state: "blocked", question: "q?", lastHeartbeat: 0, heartbeatBudgetMs: 86_400_000,
      operatorHold: { since: 0, note: "operator" },
    }));
    const calls: any[] = [];
    const d = createDaemon({ store, now: () => 31 * 60_000, notify: async (a) => { calls.push(a); }, blockedRenudgeMs: 30 * 60_000 });
    await d.sweep();
    expect(calls.filter((c) => /CREW BLOCKED REMINDER/.test(c.message))).toHaveLength(0);
  });
});

