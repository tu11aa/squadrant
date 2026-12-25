// #1303: Undo right after a drop puts the card, and the children dropped with it, back where they were.
import { describe, expect, it } from "vitest";
import { captain, CMD, OP, world } from "./helpers.js";

type World = ReturnType<typeof world>;
const lines = (x: World, id: string) => x.store.events("alpha", { task: id }).filter((e) => e.text === "Drop undone");
const pending = (x: World, id: string) => x.get(id).messages.filter((m) => m.state === "pending");

/** A captain at work on t1. */
function captainAtWork() {
  const x = world();
  x.act({ type: "task.create", title: "Plan", difficulty: "hard", start: true });
  x.run("t1");
  x.act({ type: "task.accept-plan", id: "t1" });
  x.engine.internal.settle("alpha", "t1", "m1", "delivered");
  return x;
}
/** Drop, and the stop message reaches its session. */
function dropTold(x: World, id = "t1", keepSessions = true) {
  x.act({ type: "task.drop", id, keepSessions });
  const stop = x.get(id).messages.at(-1)!;
  x.engine.internal.settle("alpha", id, stop.id, "delivered");
}

describe("undo of a drop", () => {
  it("puts a card at work back where it was, and tells the session once that the task goes on", () => {
    const x = captainAtWork();
    dropTold(x);
    const reply = x.act({ type: "task.undo-drop", id: "t1" });
    const t = x.get("t1");
    expect(t).toMatchObject({ stage: "progress", plan: { acceptedAt: expect.any(Number) } });
    expect(t.endedAt).toBeUndefined();
    expect(t.sessionKept).toBeUndefined();
    expect(reply.message).toBe("t1 is back in In progress.");
    expect(pending(x, "t1").map((m) => m.text)).toEqual(["The drop was undone: the task goes on. Go on from where you stopped."]);
    expect(lines(x, "t1")).toHaveLength(1);
  });

  it("takes back a stop message and a close that have not happened yet, and says nothing", () => {
    const x = captainAtWork();
    x.act({ type: "task.drop", id: "t1" });
    expect(x.get("t1").closing).toBeDefined();
    x.act({ type: "task.undo-drop", id: "t1" });
    expect(x.get("t1").closing).toBeUndefined();
    expect(x.get("t1").messages.at(-1)).toMatchObject({ kind: "stop", state: "not-delivered", reason: "the drop was undone" });
    expect(pending(x, "t1")).toEqual([]);
    expect(x.card("t1")).toMatchObject({ column: "progress", facts: [] });
  });

  it("tells the session to go on when the stop message arrives after all", () => {
    const x = captainAtWork();
    x.act({ type: "task.drop", id: "t1" });
    const stop = x.get("t1").messages.at(-1)!;
    x.act({ type: "task.undo-drop", id: "t1" });
    x.engine.internal.settle("alpha", "t1", stop.id, "delivered");
    x.engine.internal.settle("alpha", "t1", stop.id, "delivered");
    expect(pending(x, "t1").map((m) => m.kind)).toEqual(["note"]);
  });

  it("leaves a session that is closed by then closed, and the card says it can be resumed", () => {
    const x = captainAtWork();
    dropTold(x, "t1", false);
    x.engine.internal.sessionEnded("alpha", "t1", "Closed its session");
    x.w.lights.t1 = "closed";
    x.act({ type: "task.undo-drop", id: "t1" });
    expect(x.card("t1")).toMatchObject({ column: "waiting", stage: "progress", light: "closed", waiting: { kind: "lost" } });
  });

  it.each([
    ["a finished report", { type: "report.finished", id: "t1", note: "done it" } as const, "finished"],
    ["a gave-up report", { type: "report.gave-up", id: "t1", reason: "stuck" } as const, "gave-up"],
    ["an open question", { type: "report.ask", id: "t1", question: "which one?" } as const, "question"],
  ])("brings back %s", (_name, report, kind) => {
    const x = captainAtWork();
    x.act(report, captain("t1"));
    const before = x.card("t1");
    x.act({ type: "task.drop", id: "t1" });
    x.act({ type: "task.undo-drop", id: "t1" });
    const after = x.card("t1");
    expect(after.waiting?.kind).toBe(kind);
    expect([after.stage, after.finished, after.gaveUp, after.question]).toEqual([before.stage, before.finished, before.gaveUp, before.question]);
  });

  it("brings back a plan waiting in Planning, and a message that was on its way", () => {
    const x = world();
    x.act({ type: "task.create", title: "Plan", difficulty: "hard", start: true });
    x.run("t1");
    x.act({ type: "report.plan-ready", id: "t1", note: "read it" }, captain("t1"));
    x.act({ type: "task.revise-plan", id: "t1", comment: "shorter" });
    x.act({ type: "task.drop", id: "t1" });
    x.act({ type: "task.undo-drop", id: "t1" });
    expect(x.get("t1").stage).toBe("planning");
    expect(pending(x, "t1").map((m) => m.kind)).toEqual(["plan-revise"]);
  });

  it("brings back the children dropped with it, each where it was, with one line per card", () => {
    const x = captainAtWork();
    for (const title of ["one", "two", "three"]) x.act({ type: "task.create", title, parent: "t1" }, captain("t1"));
    x.act({ type: "task.drop", id: "t2" });
    x.act({ type: "task.start", id: "t3" });
    x.run("t3", "crew");
    x.act({ type: "report.finished", id: "t3", note: "ok" }, { role: "crew", via: "mcp", task: "t3" });
    x.act({ type: "task.drop", id: "t1" });
    const reply = x.act({ type: "task.undo-drop", id: "t1" });
    expect(["t1", "t2", "t3", "t4"].map((id) => x.get(id).stage)).toEqual(["progress", "dropped", "progress", "backlog"]);
    expect(x.get("t3").finished?.note).toBe("ok");
    expect(x.get("t3").droppedWith).toBeUndefined();
    expect(reply.message).toBe("t1 is back in In progress, and with it t3, t4.");
    for (const id of ["t1", "t3", "t4"]) expect(lines(x, id)).toHaveLength(1);
    expect(lines(x, "t2")).toHaveLength(0);
  });

  it("starts again what was being started", () => {
    const x = world();
    x.act({ type: "task.create", title: "Plan", difficulty: "hard", start: true });
    x.act({ type: "task.drop", id: "t1" });
    const reply = x.act({ type: "task.undo-drop", id: "t1" });
    expect(x.get("t1").setup?.steps.find((s) => s.key === "start")?.state).toBe("running");
    expect(reply.effects).toEqual([{ kind: "start", project: "alpha", task: "t1" }]);
  });

  it("is the operator's, also through the commander with their words", () => {
    const x = captainAtWork();
    x.act({ type: "task.drop", id: "t1" });
    expect(() => x.act({ type: "task.undo-drop", id: "t1" }, captain("t1"))).toThrow(/operator's word/);
    expect(() => x.act({ type: "task.undo-drop", id: "t1" }, CMD)).toThrow(/operator's/);
    x.act({ type: "task.undo-drop", id: "t1" }, { ...CMD, word: "undo that" });
    expect(x.get("t1").stage).toBe("progress");
  });

  it("is refused for a card that was not dropped, or that came back another way", () => {
    const x = captainAtWork();
    expect(() => x.act({ type: "task.undo-drop", id: "t1" })).toThrow("t1 has no drop to undo");
    x.act({ type: "task.drop", id: "t1" });
    x.act({ type: "task.reopen", id: "t1" }, OP);
    expect(() => x.act({ type: "task.undo-drop", id: "t1" })).toThrow("t1 has no drop to undo");
  });

  it("is refused for a child that went with its parent", () => {
    const x = captainAtWork();
    x.act({ type: "task.create", title: "one", parent: "t1" }, captain("t1"));
    x.act({ type: "task.drop", id: "t1" });
    expect(() => x.act({ type: "task.undo-drop", id: "t2" })).toThrow("t2 was dropped with t1; undo that drop");
  });
});
