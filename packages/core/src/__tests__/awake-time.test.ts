import { describe, it, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { awakeElapsedMs } from "@squadrant/patrol";
import { createDaemon } from "../daemon/reduce.js";
import { createStore } from "../store.js";
import { evaluateStall } from "../watchdog.js";
import type { TaskRecord } from "@squadrant/shared";

const MIN = 60_000;
const HOUR = 60 * MIN;

function rec(over: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: "t1", project: "p", name: "crew-1", provider: "claude", mode: "interactive", state: "working",
    task: "t", createdAt: 0, lastHeartbeat: 0, lastEvent: "task.progress", heartbeatBudgetMs: 5 * MIN,
    attempts: [], firstTurnConfirmedAt: 1, ...over,
  } as TaskRecord;
}

describe("awake time drives the timer-based actions (#1112)", () => {
  const sleeps = [{ from: 10 * MIN, to: 14 * HOUR, kind: "sleep" as const }];
  const awake = (a: number, b: number) => awakeElapsedMs(sleeps, a, b);
  const dir = () => mkdtempSync(join(tmpdir(), "susp-d-"));

  it("evaluateStall: a pending tool that spanned a sleep is not stalled", () => {
    const r = rec({ pendingTool: { name: "Bash", since: 5 * MIN } as any });
    const now = 14 * HOUR + MIN;
    expect(evaluateStall(r, now)?.state).toBe("stalled");
    expect(evaluateStall(r, now, undefined, undefined, awake)).toBeNull();
  });

  it("ceiling: 14h of sleep does not reach a live crew's ceiling, 8h of awake time does (CREW OVERTIME, #1112 D11)", async () => {
    const d1 = dir();
    try {
      const store = createStore(d1);
      store.put(rec());
      const now = 14 * HOUR + 2 * MIN;
      const calls: any[] = [];
      const d = createDaemon({ store, now: () => now, taskTimeoutMs: 8 * HOUR, awakeElapsed: awake, timersPaused: () => false, notify: async (a) => { calls.push(a); } });
      await d.sweep();
      expect(store.get("p", "t1")?.state).not.toBe("cancelled");
      expect(calls.filter((c) => /CREW TIMEOUT/.test(c.message))).toHaveLength(0);

      const later = now + 8 * HOUR;
      const d2 = createDaemon({ store, now: () => later, taskTimeoutMs: 8 * HOUR, awakeElapsed: awake, timersPaused: () => false, notify: async (a) => { calls.push(a); } });
      await d2.sweep();
      expect(store.get("p", "t1")?.state).not.toBe("cancelled");
      expect(calls.filter((c) => /CREW OVERTIME/.test(c.message))).toHaveLength(1);
    } finally { rmSync(d1, { recursive: true, force: true }); }
  });

  it("post-wake grace pauses the ceiling, stall, quiet and blocked re-nudge; surface-gone reap still runs", async () => {
    const d1 = dir();
    try {
      const store = createStore(d1);
      store.put(rec({ id: "over", createdAt: 0 }));
      store.put(rec({ id: "tool", pendingTool: { name: "Bash", since: 0 } as any, createdAt: 12 * HOUR }));
      store.put(rec({ id: "quiet", createdAt: 12 * HOUR, lastHeartbeat: 12 * HOUR }));
      store.put(rec({ id: "blk", state: "blocked", question: "q?", createdAt: 12 * HOUR, lastHeartbeat: 12 * HOUR }));
      store.put(rec({ id: "gone", state: "awaiting-input", createdAt: 12 * HOUR }));
      const calls: any[] = [];
      const d = createDaemon({
        store, now: () => 12 * HOUR + HOUR, taskTimeoutMs: HOUR, timersPaused: () => true,
        isSurfaceAlive: async (r) => (r.id === "gone" ? "gone" : "alive"),
        notify: async (a) => { calls.push(a); },
      });
      await d.sweep();
      expect(calls).toEqual([]);
      expect(store.get("p", "over")?.state).toBe("working");
      expect(store.get("p", "tool")?.state).toBe("working");
      expect(store.get("p", "gone")?.state).toBe("cancelled");
    } finally { rmSync(d1, { recursive: true, force: true }); }
  });
});
