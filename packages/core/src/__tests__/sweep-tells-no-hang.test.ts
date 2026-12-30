// A crew that hangs is Patrol's to find and to tell. The sweep marks it for the board and
// repairs what it can; what a repair did is still told.
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDaemon } from "../daemon/reduce.js";
import { createStore } from "../store.js";
import type { TaskRecord } from "@squadrant/shared";

const MIN = 60_000;
const HOUR = 60 * MIN;

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "sweep-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Sweeps every minute for two hours, and at nine hours; says what was told and how the record ended. */
async function watch(over: Partial<TaskRecord>, surface: "alive" | "gone" | "unknown" = "alive") {
  const store = createStore(dir);
  store.put({
    id: "t", name: "c1", project: "p", provider: "claude", mode: "interactive", state: "working", task: "t",
    createdAt: 0, lastHeartbeat: 0, lastEvent: "task.progress", heartbeatBudgetMs: 5 * MIN, firstTurnConfirmedAt: 1,
    attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 0 }], ...over,
  });
  const told: string[] = [];
  let t = 0;
  const d = createDaemon({ store, now: () => t, isSurfaceAlive: async () => surface, notify: async (a) => { told.push(`${a.project}: ${a.message}`); } });
  for (t = 0; t <= 2 * HOUR; t += MIN) await d.sweep();
  const at2h = store.get("p", "t")?.state;
  t = 9 * HOUR;
  await d.sweep();
  return { told, at2h, at9h: store.get("p", "t")?.state };
}

describe("the sweep tells nobody that a crew hangs", () => {
  it("a tool open for hours: marked stalled, no message, also not to the project that asked for the work", async () => {
    expect(await watch({ pendingTool: { name: "Bash", since: 0 }, originProject: "other" })).toEqual({ told: [], at2h: "stalled", at9h: "stalled" });
  });

  it("quiet for hours with no tool open: stays working, no message", async () => {
    expect(await watch({})).toEqual({ told: [], at2h: "working", at9h: "working" });
  });

  it("a question open for hours: stays blocked, no reminder", async () => {
    expect(await watch({ state: "blocked", question: "which db?" })).toEqual({ told: [], at2h: "blocked", at9h: "blocked" });
  });

  it.each(["alive", "unknown"] as const)("a crew past the 8 hours whose tab is %s: left alone, no message", async (surface) => {
    expect(await watch({ heartbeatBudgetMs: 24 * HOUR }, surface)).toEqual({ told: [], at2h: "working", at9h: "working" });
  });
});

describe("what a repair did is told", () => {
  it("a silent headless crew: marked stalled without a word, stopped at the ceiling with CREW TIMEOUT", async () => {
    const r = await watch({ mode: "headless" });
    expect(r).toMatchObject({ at2h: "stalled", at9h: "cancelled" });
    expect(r.told).toEqual([expect.stringMatching(/^p: CREW TIMEOUT /)]);
  });

  it("a crew whose tab is gone: cancelled, no message", async () => {
    expect(await watch({ pendingTool: { name: "Bash", since: 0 } }, "gone")).toEqual({ told: [], at2h: "cancelled", at9h: "cancelled" });
  });
});
