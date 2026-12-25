import { describe, expect, it } from "vitest";
import { captain, OP, world } from "./helpers.js";

/** A captain (t1) with one child per step; the children are t2, t3, ... in the order given. */
function plan(...steps: (string | undefined)[]) {
  const x = world();
  x.act({ type: "task.create", title: "Parent", start: true, difficulty: "hard" }); x.run("t1");
  steps.forEach((step, i) => {
    const t = x.engine.internal.crewStarting({ project: "alpha", parent: "t1", title: `Child ${i}`, text: "do it", step, by: captain("t1") });
    x.run(t.id, "crew");
  });
  const finish = (id: string) => x.act({ type: "report.finished", id, note: "ok" }, { role: "crew", via: "mcp", task: id });
  const told = () => x.get("t1").messages.filter((m) => m.kind === "note").map((m) => m.text);
  return { ...x, finish, told };
}

describe("a step that is done again", () => {
  it("tells the captain once: which child, its step, the comment and the later children in order", () => {
    const x = plan("1", "10", "3", "2.2", "2.1");
    x.finish("t2"); x.finish("t4"); x.finish("t6"); x.act({ type: "task.done", id: "t6" });
    x.act({ type: "task.redo", id: "t2", comment: "use cents, not euros" });
    expect(x.told()).toHaveLength(1);
    const [m] = x.told();
    expect(m).toContain('The operator sent back t2 (step 1) "Child 0"');
    expect(m).toContain("use cents, not euros");
    expect(m).toContain('crew "t2-x" already has this; do not send it again');
    expect(m.split("\n").filter((l) => l.startsWith("- "))).toEqual([
      '- t6 (step 2.1) "Child 4": Done',
      '- t5 (step 2.2) "Child 3": In progress',
      '- t4 (step 3) "Child 2": In progress, reported finished',
      '- t3 (step 10) "Child 1": In progress',
    ]);
    expect(x.get("t1").messages.at(-1)).toMatchObject({ from: "operator", state: "pending" });
  });

  it("tells the captain when a child is reopened", () => {
    const x = plan("1", "2");
    x.finish("t2"); x.act({ type: "task.done", id: "t2" });
    x.act({ type: "task.reopen", id: "t2" });
    expect(x.told()).toHaveLength(1);
    expect(x.told()[0]).toContain('The operator reopened t2 (step 1) "Child 0"');
    expect(x.told()[0]).toContain('- t3 (step 2) "Child 1": In progress');
    expect(x.told()[0]).not.toContain("already has this"); // a reopened child's session is not told
  });

  it.each([
    ["side by side", ["2.1", "2.2"]],
    ["earlier", ["2", "1"]],
    ["without a step", [undefined, "2"]],
    ["followed by one without a step", ["1", undefined]],
  ])("has no list but still the message: %s", (_, steps) => {
    const x = plan(...steps);
    x.finish("t2");
    x.act({ type: "task.redo", id: "t2" });
    expect(x.told()).toHaveLength(1);
    expect(x.told()[0]).not.toContain("Later");
  });

  it.each(["task.done", "task.drop"] as const)("says nothing to a parent after %s", (type) => {
    const x = plan("1", "2");
    x.finish("t2"); x.act({ type: "task.done", id: "t2" }); x.act({ type, id: "t1" });
    x.act({ type: "task.reopen", id: "t2" });
    expect(x.told()).toEqual([]);
  });

  it("says nothing to a parent with no session, and nothing for a task without a parent", () => {
    const x = world();
    x.act({ type: "task.create", title: "Parent" });
    x.act({ type: "task.create", title: "Kid", parent: "t1", step: "1" });
    x.act({ type: "task.drop", id: "t2" }); x.act({ type: "task.reopen", id: "t2" });
    expect(x.get("t1").messages).toEqual([]);
    x.act({ type: "task.create", title: "Alone", start: true, difficulty: "hard" }, OP); x.run("t3");
    x.act({ type: "report.finished", id: "t3", note: "ok" }, captain("t3"));
    x.act({ type: "task.redo", id: "t3" });
    expect(x.get("t3").messages.map((m) => m.kind)).toEqual(["redo"]);
  });
});
