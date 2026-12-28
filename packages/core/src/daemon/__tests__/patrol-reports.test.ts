// The silent places of the daemon that lost a message or a crew: each one tells Patrol.
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { patrolInbox, _resetReportCapForTest, type FaultEntry, type TaskRecord } from "@squadrant/shared";
import { createStore } from "../../store.js";
import { createDelivery } from "../delivery-loop.js";
import { createDaemon } from "../reduce.js";

const told = (root?: string): FaultEntry[] => {
  const dir = patrolInbox(root);
  return existsSync(dir) ? readdirSync(dir).map((f) => JSON.parse(readFileSync(join(dir, f), "utf-8")) as FaultEntry) : [];
};
const rec = (id: string, over: Partial<TaskRecord> = {}): TaskRecord => ({
  id, project: "p", provider: "claude", mode: "interactive", state: "working", task: "t", createdAt: 0, lastHeartbeat: 990, heartbeatBudgetMs: 86_400_000,
  attempts: [{ attemptId: "a0", startedAt: 0, lastHeartbeatAt: 990 }], ...over,
} as TaskRecord);
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "patrol-reports-")); _resetReportCapForTest(); });

describe("what the daemon tells Patrol", () => {
  it("a crew that could not be launched", async () => {
    const d = createDaemon({ store: createStore(dir), now: () => 1000, launchHeadless: async () => { throw new Error("no adapter for x"); } });
    await d.handle({ kind: "dispatch", record: rec("launch1", { mode: "headless", state: "submitted" }) });
    await new Promise((r) => setTimeout(r, 20));
    expect(told().filter((e) => e.task === "launch1")).toMatchObject([{ area: "crews", first: true, error: { message: "no adapter for x" } }]);
  });
  it("a first turn that did not arrive, also when sending it again throws", async () => {
    for (const [id, resendFirstTurn] of [["turn1", async () => ({ delivered: false })], ["turn2", async () => { throw new Error("no pane"); }]] as const) {
      const root = mkdtempSync(join(tmpdir(), "patrol-reports-"));
      const store = createStore(root);
      store.put(rec(id));
      await createDaemon({ store, now: () => 1000, firstTurnUndeliveredBudgetMs: 100, notify: async () => {}, resendFirstTurn }).sweep();
      expect(told().filter((e) => e.task === id)).toMatchObject([{ area: "messages", first: true }]);
    }
  });
  it("a message for the captain that could not be written", async () => {
    writeFileSync(join(dir, "inbox"), "a file where the folder of the mailboxes should be");
    const { defaultNotify } = createDelivery({ stateRoot: dir, store: createStore(dir), log: () => {}, isPidAlive: () => true, opts: { captainCrewTier: () => "alert_only", captainDigestWindowMs: 60_000 } } as never, undefined);
    await defaultNotify({ project: "p", message: "CREW DONE", record: rec("m1"), event: { type: "task.done", id: "m1" } } as never);
    expect(told(dir)).toMatchObject([{ area: "messages", first: true, project: "p", task: "m1" }]);
  });
});
