// #1308: one rule for Mark reached: always possible on an open goal, after a warning that names the open work.
import { describe, expect, it } from "vitest";
import { statusText, goalLine } from "../status-text.js";
import { captain, CMD, OP, world } from "./helpers.js";

type World = ReturnType<typeof world>;
const goal = (x: World) => x.board().goals[0];
const notices = (x: World) => x.engine.internal.goalsAllDone("alpha");

function withGoal(horizon: "day" | "week" = "day") {
  const x = world();
  x.act({ type: "goal.create", text: "Ship", horizon });
  return x;
}
const addDone = (x: World) => { const id = x.act({ type: "task.create", title: "T", goal: "g1" }).task!.id; x.act({ type: "task.done", id }); return id; };

describe("goal.reach", () => {
  it.each([["no cards", () => {}], ["all cards done", addDone], ["a period that is over", (x: World) => { x.w.now += 3 * 86_400_000; }]] as const)("goes through at once with %s", (_name, set) => {
    const x = withGoal();
    set(x);
    const reply = x.act({ type: "goal.reach", id: "g1" });
    expect(reply.open).toBeUndefined();
    expect(goal(x).state).toBe("reached");
    expect(goal(x).history.at(-1)!.text).toBe("Goal reached");
  });

  it("changes nothing with open cards and names them; withOpen goes through and the history says what was open", () => {
    const x = withGoal();
    x.act({ type: "task.create", title: "Build it", goal: "g1" });
    for (let i = 0; i < 2; i++) {
      const reply = x.act({ type: "goal.reach", id: "g1" });
      expect(reply.open).toEqual(['t1 "Build it"']);
      expect(reply.message).toContain('still open: t1 "Build it"');
      expect(goal(x).state).toBe("open");
    }
    x.act({ type: "goal.reach", id: "g1", withOpen: true });
    expect(goal(x).state).toBe("reached");
    expect(goal(x).history.at(-1)!.text).toBe('Goal reached with work still open: t1 "Build it"');
  });

  it("counts the open child of a done parent", () => {
    const x = withGoal();
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1" });
    x.run("t1");
    x.act({ type: "task.create", title: "Kid", parent: "t1" }, captain("t1"));
    x.act({ type: "task.done", id: "t1" });
    expect(goal(x)).toMatchObject({ linked: 1, done: 1, allDone: false });
    expect(goalLine(goal(x), x.board().today)).not.toContain("mark it reached?");
    expect(x.act({ type: "goal.reach", id: "g1" }).open).toEqual(['t2 "Kid"']);
    expect(notices(x)).toEqual([]);
  });

  it("answers the commander the same way, with the operator's words", () => {
    const x = withGoal();
    x.act({ type: "task.create", title: "Build it", goal: "g1" });
    const warned = x.act({ type: "goal.reach", id: "g1" }, { ...CMD, word: "we are there" });
    expect(warned.open).toHaveLength(1);
    expect(warned.message).toContain("only after their yes");
    x.act({ type: "goal.reach", id: "g1", withOpen: true }, { ...CMD, word: "yes, anyway" });
    expect(goal(x).state).toBe("reached");
  });

  it("asks the question on open goals only", () => {
    const x = withGoal();
    addDone(x);
    expect(goalLine(goal(x), x.board().today)).toContain("mark it reached?");
    for (const type of ["goal.reach", "goal.let-go"] as const) {
      x.act({ type, id: "g1" }, OP);
      expect(goalLine(goal(x), x.board().today)).not.toContain("mark it reached?");
      x.act({ type: "goal.reopen", id: "g1" });
    }
  });
});

describe("all tasks of a goal are done", () => {
  it("is one notice each time it becomes true, also over a restart", () => {
    const x = withGoal();
    expect(notices(x)).toEqual([]);
    const id = addDone(x);
    expect(notices(x).map((n) => [n.goal.id, n.task.id])).toEqual([["g1", id]]);
    expect(notices(x)).toEqual([]);
    expect(x.store.goals("group:shop")[0].allDoneAt).toBeDefined(); // on disk, so a restarted daemon stays quiet
    x.act({ type: "task.create", title: "more", goal: "g1" });
    expect(notices(x)).toEqual([]);
    x.act({ type: "task.done", id: "t2" });
    expect(notices(x)).toHaveLength(1);
    expect(x.store.events("alpha", { goal: "g1" }).filter((e) => e.kind === "goal.all-done")).toHaveLength(2);
  });

  it("notices again after the goal was reopened by a task and the task is done again", () => {
    const x = withGoal();
    addDone(x);
    notices(x);
    x.act({ type: "goal.reach", id: "g1" });
    x.act({ type: "task.reopen", id: "t1" });
    x.act({ type: "task.done", id: "t1" });
    expect(notices(x)).toHaveLength(1);
  });

  it("stands in what waits for the operator until the goal is marked or gets new work", () => {
    const x = withGoal();
    addDone(x);
    const waiting = () => statusText(x.board()).split("\n\n").find((s) => s.startsWith("Waiting for you"));
    expect(waiting()).toBe('Waiting for you (1)\n  goal g1 "Ship": all its tasks are done, mark it reached?');
    x.act({ type: "goal.reach", id: "g1" });
    expect(waiting()).toBeUndefined();
    x.act({ type: "goal.reopen", id: "g1" });
    x.act({ type: "task.create", title: "more", goal: "g1" });
    expect(waiting()).toBeUndefined();
  });
});
