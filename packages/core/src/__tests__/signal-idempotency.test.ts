// #1177: a retried `crew signal` (same idempotency key) is applied once, end to end through the daemon handler.
import { describe, it, expect } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDaemon } from "../daemon/reduce.js";
import { createStore } from "../store.js";
import { runCrewSignal, buildSignalRequest } from "../crew-signal.js";
import type { TaskRecord } from "@squadrant/shared";

const rec = (): TaskRecord => ({
  id: "t1", project: "p", provider: "claude", mode: "interactive", state: "working", task: "t",
  createdAt: 1, lastHeartbeat: 1, lastEvent: "", heartbeatBudgetMs: 1000, attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
});

describe("signal idempotency (#1177)", () => {
  it("applies a keyed review event once, however often it is retried — even concurrently", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sig-idem-"));
    const store = createStore(dir);
    store.put(rec());
    const events: string[] = [];
    const d = createDaemon({ store, now: () => 2000, onEvent: (_r, e) => { events.push(e.type); } });
    const req = buildSignalRequest("review", { taskId: "t1", project: "p", message: "ready", idempotencyKey: "k-1" });
    const results = await Promise.all([d.handle(req as any), d.handle(req as any), d.handle(req as any)]);
    await d.handle(req as any);
    expect(events).toEqual(["task.review"]);
    expect(new Set(results.map((r) => (r as TaskRecord).state))).toEqual(new Set(["review"]));
    expect(store.get("p", "t1")?.appliedKeys).toEqual(["task.review:k-1"]);
  });

  it("an unkeyed event is untouched: it applies every time", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sig-idem-"));
    const store = createStore(dir);
    store.put(rec());
    const events: string[] = [];
    const d = createDaemon({ store, now: () => 2000, onEvent: (_r, e) => { events.push(e.type); } });
    const req = buildSignalRequest("review", { taskId: "t1", project: "p", message: "ready" });
    await d.handle(req as any);
    await d.handle(req as any);
    expect(events).toEqual(["task.review", "task.review"]);
    expect(store.get("p", "t1")?.appliedKeys).toBeUndefined();
  });

  it("the CLI retry of a done signal that already landed is a quiet no-op, not an 'already terminal' error", async () => {
    const calls: any[] = [];
    const done = { ...rec(), state: "done" as const, appliedKeys: ["task.done:k-done"] };
    const call = async (req: any) => { calls.push(req); return done; };
    await expect(runCrewSignal("done", { taskId: "t1", project: "p", message: "ok", idempotencyKey: "k-done", writeResult: () => "" }, { call })).resolves.toBeUndefined();
    expect(calls.map((c) => c.kind)).toEqual(["status"]); // no event emitted
    // …whereas the same retry without the key still refuses loudly (#557).
    await expect(runCrewSignal("done", { taskId: "t1", project: "p", message: "ok", writeResult: () => "" }, { call })).rejects.toThrow(/already terminal/);
  });

  it("a keyed done that changed nothing (lost a race) does not consume its key: the retry is applied (R1)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sig-idem-"));
    const store = createStore(dir);
    store.put({ ...rec(), state: "review" }); // the crew raced into review: its done is liveness-only there (#605)
    const d = createDaemon({ store, now: () => 2000 });
    const req = buildSignalRequest("done", { taskId: "t1", project: "p", message: "ok", idempotencyKey: "k-d", writeResult: () => "" });
    expect(((await d.handle(req as any)) as TaskRecord).state).toBe("review"); // the CLI reports "not applied"
    expect(store.get("p", "t1")?.appliedKeys ?? []).toEqual([]);
    store.put({ ...store.get("p", "t1")!, state: "working" }); // the captain sent feedback
    expect(((await d.handle(req as any)) as TaskRecord).state).toBe("done"); // the retry lands
  });

  it("one key on a blocked and then a done stays two signals: the done is applied (R1)", async () => {
    const dir = mkdtempSync(join(tmpdir(), "sig-idem-"));
    const store = createStore(dir);
    store.put(rec());
    const events: string[] = [];
    const d = createDaemon({ store, now: () => 2000, onEvent: (_r, e) => { events.push(e.type); } });
    await d.handle(buildSignalRequest("blocked", { taskId: "t1", project: "p", question: "q?", idempotencyKey: "k" }) as any);
    await d.handle(buildSignalRequest("done", { taskId: "t1", project: "p", message: "ok", idempotencyKey: "k", writeResult: () => "" }) as any);
    expect(events).toEqual(["task.blocked", "task.done"]);
    expect(store.get("p", "t1")?.state).toBe("done");
  });

  it("the CLI pre-check is scoped too: a done after a blocked with the same key is emitted", async () => {
    const calls: any[] = [];
    const blocked = { ...rec(), state: "blocked" as const, appliedKeys: ["task.blocked:k"] };
    const call = async (req: any) => { calls.push(req); return req.kind === "status" ? blocked : { ...blocked, state: "done" }; };
    await runCrewSignal("done", { taskId: "t1", project: "p", message: "ok", idempotencyKey: "k", writeResult: () => "" }, { call });
    expect(calls.map((c) => c.kind)).toEqual(["status", "event"]);
  });
});
