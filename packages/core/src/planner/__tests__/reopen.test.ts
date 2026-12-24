// #1303: reopening a parent brings back the children that were dropped together with it.
import { describe, expect, it } from "vitest";
import { captain, CMD, OP, world } from "./helpers.js";

/** A captain's card t1 with three children: t2 dropped on its own, t3 and t4 still open. */
function family() {
  const x = world();
  x.act({ type: "task.create", title: "Plan", difficulty: "hard", start: true });
  x.run("t1");
  for (const title of ["one", "two", "three"]) x.act({ type: "task.create", title, parent: "t1" }, captain("t1"));
  x.act({ type: "task.drop", id: "t2" });
  return x;
}

describe("reopening a parent", () => {
  it.each([["the operator", OP], ["its captain", captain("t1")]] as const)("by %s brings back the children dropped with it, not one dropped earlier", (_who, by) => {
    const x = family();
    x.act({ type: "task.drop", id: "t1" });
    const reply = x.act({ type: "task.reopen", id: "t1" }, by);
    expect(["t1", "t2", "t3", "t4"].map((id) => x.get(id).stage)).toEqual(["backlog", "dropped", "backlog", "backlog"]);
    expect(reply.message).toBe("t1 is back in the backlog, and with it t3, t4.");
    for (const id of ["t1", "t3", "t4"]) expect(x.store.events("alpha", { task: id }).filter((e) => e.kind === "task.reopened")).toHaveLength(1);
  });

  it("works the same through a move to the backlog, from the commander", () => {
    const x = family();
    x.act({ type: "task.drop", id: "t1" });
    x.act({ type: "task.move", id: "t1", to: "backlog" }, CMD);
    expect(x.get("t3").stage).toBe("backlog");
  });

  it("leaves a child that was brought back and dropped again on its own", () => {
    const x = family();
    x.act({ type: "task.drop", id: "t1" });
    x.act({ type: "task.reopen", id: "t3" });
    x.act({ type: "task.drop", id: "t3" });
    x.act({ type: "task.reopen", id: "t1" });
    expect([x.get("t3").stage, x.get("t4").stage]).toEqual(["dropped", "backlog"]);
  });

  it("leaves a child that is done as it is", () => {
    const x = family();
    x.run("t3", "crew");
    x.act({ type: "task.done", id: "t3" });
    x.act({ type: "task.drop", id: "t1" });
    x.act({ type: "task.reopen", id: "t1" });
    expect(x.get("t3").stage).toBe("done");
  });
});
