// A crew's report that finds no daemon is kept on disk and applied when the daemon is back.
import { beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TaskRecord } from "@squadrant/shared";
import { runCrewSignal, performCrewSignal, applyKeptReports, endsAfterKeptReports, keptReportsWait, type KeptReport } from "../crew-signal.js";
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
  const log: string[] = [];
  const apply = (check: (r: KeptReport, again: boolean) => Promise<void> = async () => {}) => applyKeptReports(root, (req) => d.handle(req as never), check, (m) => log.push(m));
  /** The pid floor found the process of a crew dead, as the daemon takes it in. */
  const gone = (id = "t1", start: () => unknown = () => {}) => endsAfterKeptReports(root, d.handle.bind(d), start)({ kind: "event", project: "p", event: { type: "task.session.ended", id, source: "pid-floor" } });
  return { store, told, log, apply, gone };
}
const pause = () => new Promise((r) => setTimeout(r, 5));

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

  it("a done or review is looked at before it counts, with what the crew said about its work", async () => {
    for (const signal of ["done", "review"] as const) {
      const claim = { liveCheck: "/runs/1", liveResult: "partly", prText: "/drafts/pr.md", worktree: "/wt" };
      expect(await performCrewSignal(signal, { ...who, message: signal, ...claim }, { call: down })).toContain("you are told if something is missing");
      const x = daemon();
      const seen: unknown[] = [];
      await x.apply(async (r) => { seen.push([r, x.store.get("p", "t1")!.state]); });
      expect(seen).toEqual([[expect.objectContaining({ project: "p", taskId: "t1", signal, message: signal, ...claim }), "working"]]);
      expect(x.store.get("p", "t1")!.state).toBe(signal);
    }
  });

  it("one that is refused does not count, is not tried again, and does not hold the ones behind it", async () => {
    await runCrewSignal("done", { ...who, message: "built" }, { call: down });
    await new Promise((r) => setTimeout(r, 2));
    await runCrewSignal("blocked", { ...who, question: "which db?" }, { call: down });
    expect(keptReportsWait(root)).toBe(true);
    const x = daemon();
    await x.apply(async () => { throw new Error("No live check."); });
    expect(x.store.get("p", "t1")).toMatchObject({ state: "blocked", question: "which db?" });
    expect(x.told.filter((m) => m.includes("DONE"))).toEqual([]);
    expect(x.log).toEqual([expect.stringContaining("No live check.")]);
    expect(readdirSync(join(root, "_crew-inbox"))).toEqual([]);
    expect(keptReportsWait(root)).toBe(false);
  });

  it("the end of the crew's session, found while its work is looked at, counts after what it said", async () => {
    for (const [passes, state] of [[true, "done"], [false, "cancelled"]] as const) {
      await runCrewSignal("done", { ...who, message: "built" }, { call: down });
      const x = daemon();
      let decide!: () => void;
      const run = x.apply(() => new Promise((ok, no) => { decide = () => (passes ? ok() : no(new Error("No live check."))); }));
      const end = x.gone();
      await pause();
      expect(x.store.get("p", "t1")!.state).toBe("working");
      decide();
      await Promise.all([run, end]);
      expect(x.store.get("p", "t1")!.state).toBe(state);
      expect(x.told.filter((m) => m.includes("DONE"))).toHaveLength(passes ? 1 : 0);
    }
  });

  it("also of a crew whose report stands behind another one, and it waits no longer than for its own", async () => {
    const all: Record<string, () => void> = {};
    for (const taskId of ["t1", "t2", "t3"]) { await runCrewSignal("done", { ...who, taskId, message: "built" }, { call: down }); await pause(); }
    const x = daemon();
    for (const id of ["t2", "t3"]) x.store.put({ ...record(), id });
    const run = x.apply((r) => new Promise((ok) => { all[r.taskId] = ok; }));
    const ends = [x.gone("t2"), x.gone("t3")];
    all.t1(); await pause();
    expect(x.store.get("p", "t2")!.state).toBe("working");
    all.t2();
    expect(await ends[0]).toMatchObject({ id: "t2", state: "done" });
    expect(x.store.get("p", "t3")!.state).toBe("working");
    all.t3(); await pause();
    await Promise.all([run, ends[1]]);
    expect(x.store.get("p", "t3")!.state).toBe("done");
  });

  it("the end of a session has a kept report applied when nothing else does, and one without a report does not wait", async () => {
    await runCrewSignal("done", { ...who, message: "built" }, { call: down });
    const x = daemon();
    x.store.put({ ...record(), id: "t2" });
    expect(await x.gone("t2", () => { throw new Error("must not start"); })).toMatchObject({ state: "cancelled" });
    expect(await x.gone("t1", () => x.apply())).toMatchObject({ state: "done" });
  });

  it("a report kept while others are applied is taken along, and a done said twice is known as such", async () => {
    await runCrewSignal("done", { ...who, message: "one" }, { call: down });
    await pause();
    await runCrewSignal("done", { ...who, message: "two" }, { call: down });
    const x = daemon();
    const seen: unknown[] = [];
    await x.apply(async (r, again) => {
      seen.push([r.message, again]);
      if (r.message === "two") { await pause(); await runCrewSignal("done", { ...who, message: "three" }, { call: down }); }
      if (r.message !== "three") throw new Error("not yet");
    });
    expect(seen).toEqual([["one", true], ["two", false], ["three", false]]);
    expect(x.store.get("p", "t1")!.state).toBe("done");
  });

  it("blocked and failed are not looked at", async () => {
    await runCrewSignal("blocked", { ...who, question: "q" }, { call: down });
    await runCrewSignal("failed", { ...who, error: "e" }, { call: down });
    const x = daemon();
    await x.apply(async () => { throw new Error("must not be asked"); });
    expect(x.store.get("p", "t1")!.state).toBe("failed");
  });
});
