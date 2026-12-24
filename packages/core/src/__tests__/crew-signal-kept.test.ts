// A crew's report that finds no daemon is kept on disk and applied when the daemon is back.
import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskRecord } from "@squadrant/shared";
import { runCrewSignal, performCrewSignal, applyKeptReports } from "../crew-signal.js";
import { createDaemon } from "../daemon/reduce.js";
import { createStore } from "../store.js";
import { readUndelivered } from "../mailbox.js";

const inMailbox = async () => (await readUndelivered(root, "p")).filter((e) => e.kind === "captain.message");
const down = async () => { throw new Error("control plane unavailable: cannot reach squadrantd socket"); };
const record = (state: TaskRecord["state"] = "working"): TaskRecord => ({
  id: "t1", project: "p", provider: "claude", mode: "interactive", state, task: "x", name: "one",
  createdAt: 1, lastHeartbeat: 1, lastEvent: "", heartbeatBudgetMs: 1000, attempts: [{ attemptId: "a0", startedAt: 1, lastHeartbeatAt: 1 }],
});

let root: string;
function daemon(state?: TaskRecord["state"]) {
  const store = createStore(root);
  store.put(record(state));
  const told: string[] = [];
  const d = createDaemon({ store, now: () => 9_000_000_000_000, notify: ({ message }) => { told.push(message); } });
  return { store, told, apply: () => applyKeptReports(root, (req) => d.handle(req as never), () => {}) };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "kept-"));
  process.env.SQUADRANT_STATE_DIR = root;
});

const who = { taskId: "t1", project: "p" };

describe("a signal without a daemon", () => {
  it("says it is kept, and counts once at the next boot, with its own time", async () => {
    const line = await performCrewSignal("done", { ...who, message: "built" }, { call: down });
    expect(line).toContain("kept; it counts once the daemon is back");
    await performCrewSignal("done", { ...who, message: "built" }, { call: down });
    expect(await inMailbox()).toEqual([]);

    const x = daemon();
    await x.apply();
    await x.apply();
    const r = x.store.get("p", "t1")!;
    expect(r.state).toBe("done");
    expect(r.lastHeartbeat).toBeLessThan(9_000_000_000_000);
    expect(x.told.filter((m) => m.includes("DONE"))).toHaveLength(1);
    expect(await inMailbox()).toEqual([]);
  });

  it("is applied in the order it was made", async () => {
    expect(await runCrewSignal("blocked", { ...who, question: "which db?" }, { call: down })).toBe("kept");
    await new Promise((r) => setTimeout(r, 2));
    await runCrewSignal("review", { ...who, message: "look" }, { call: down });
    const x = daemon();
    await x.apply();
    expect(x.store.get("p", "t1")).toMatchObject({ state: "review", question: "which db?" });
  });

  it("is still refused for a finished task, and the captain is told why", async () => {
    await runCrewSignal("done", { ...who, message: "late" }, { call: down });
    const x = daemon("cancelled");
    await x.apply();
    expect(x.store.get("p", "t1")!.state).toBe("cancelled");
    expect(JSON.stringify(await inMailbox())).toContain("already cancelled");
  });

  it("a daemon that answers with an error is not a missing one", async () => {
    await expect(runCrewSignal("done", { ...who, message: "m" }, { call: async () => { throw new Error("unknown task t1"); } })).rejects.toThrow("unknown task");
  });
});
