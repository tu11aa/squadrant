// #1310: a done task keeps its goal, and a goal's history has one line per real change of its tasks.
import { describe, expect, it } from "vitest";
import { captain, CMD, OP, world } from "./helpers.js";

type World = ReturnType<typeof world>;
const history = (x: World, id: string) => x.board().goals.find((g) => g.id === id)!.history.map((h) => h.text).filter((t) => t.startsWith("Task "));

function two() {
  const x = world();
  x.act({ type: "goal.create", text: "A", horizon: "day" });
  x.act({ type: "goal.create", text: "B", horizon: "week" });
  return x;
}

describe("a goal's history", () => {
  it("has a line for a task created with it, linked, taken off, and moved, on both goals", () => {
    const x = two();
    x.act({ type: "task.create", title: "T", goal: "g1" });
    x.act({ type: "task.link", id: "t1", goal: "g2" });
    x.act({ type: "task.link", id: "t1", goal: null });
    x.act({ type: "task.link", id: "t1", goal: "g1" });
    expect(history(x, "g1")).toEqual(["Task created with it (t1 T)", "Task moved to g2 (t1 T)", "Task linked (t1 T)"]);
    expect(history(x, "g2")).toEqual(["Task moved here from g1 (t1 T)", "Task taken off (t1 T)"]);
  });

  it("gets nothing from linking the goal it has, or taking off none, and the reply says so", () => {
    const x = two();
    x.act({ type: "task.create", title: "T", goal: "g1" });
    expect(x.act({ type: "task.link", id: "t1", goal: "g1" }).message).toBe('t1 already belongs to the goal "A".');
    x.act({ type: "goal.reach", id: "g1", withOpen: true });
    expect(x.act({ type: "task.link", id: "t1", goal: "g1" }).message).toBe('t1 already belongs to the goal "A".');
    x.act({ type: "task.create", title: "none" });
    expect(x.act({ type: "task.link", id: "t2", goal: null }).message).toBe("t2 has no goal.");
    expect(history(x, "g1")).toEqual(["Task created with it (t1 T)"]);
    expect(x.store.events("alpha", { task: "t1" }).filter((e) => e.kind === "task.linked")).toEqual([]);
  });

  it("keeps a trace when the last task leaves a reached goal", () => {
    const x = two();
    x.act({ type: "task.create", title: "T", goal: "g1" });
    x.act({ type: "goal.reach", id: "g1", withOpen: true });
    x.act({ type: "task.link", id: "t1", goal: null });
    expect(history(x, "g1").at(-1)).toBe("Task taken off (t1 T)");
  });
});

describe("a done task", () => {
  function done(goal?: string) {
    const x = two();
    x.act({ type: "task.create", title: "T", ...(goal ? { goal } : {}) });
    x.act({ type: "task.done", id: "t1" });
    return x;
  }
  const refusal = "t1 is done and keeps its goal; reopen it first";

  it.each([
    ["moved to another goal", "g1", "g2"], ["taken off its goal", "g1", null], ["given a first goal", undefined, "g1"],
  ] as const)("cannot be %s, by the operator or the commander", (_name, from, to) => {
    const x = done(from);
    for (const by of [OP, CMD]) expect(() => x.act({ type: "task.link", id: "t1", goal: to }, by)).toThrow(refusal);
    expect(x.get("t1").goal).toBe(from);
    x.act({ type: "task.reopen", id: "t1" });
    x.act({ type: "task.link", id: "t1", goal: to });
    expect(x.get("t1").goal ?? null).toBe(to);
  });

  it("is told the same for a done child of an open parent", () => {
    const x = two();
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1" });
    x.run("t1");
    x.act({ type: "task.create", title: "kid", parent: "t1" }, captain("t1"));
    x.act({ type: "task.done", id: "t2" });
    expect(() => x.act({ type: "task.link", id: "t2", goal: "g2" })).toThrow("t2 is done and keeps its goal");
  });

  it("keeps its goal when its project leaves or joins a group", () => {
    const x = done("g1");
    x.engine.internal.syncScope("alpha");
    x.w.group.alpha = "project:alpha";
    x.engine.internal.syncScope("alpha");
    expect(x.board().goals.find((g) => g.id === x.get("t1").goal)?.text).toBe("A");
    x.w.group.alpha = "group:shop";
    x.engine.internal.syncScope("alpha");
    expect(x.board().goals.find((g) => g.id === x.get("t1").goal)?.text).toBe("A");
  });
});
