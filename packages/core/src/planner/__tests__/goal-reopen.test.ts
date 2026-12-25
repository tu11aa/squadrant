// #1307: a closed goal comes back, by hand, and by itself when a task of a reached goal is reopened.
import { describe, expect, it } from "vitest";
import { captain, CMD, OP, world } from "./helpers.js";

type World = ReturnType<typeof world>;
const goal = (x: World) => x.board().goals[0];
const told = (x: World, id: string) => x.get(id).messages.filter((m) => m.kind === "goal" && m.state === "pending").map((m) => m.text);
const delivered = (x: World, id: string) => { for (const m of x.get(id).messages) x.engine.internal.settle("alpha", id, m.id, "delivered"); };
/** Marked reached whatever is still open, and checked: a test of reopening must start from a reached goal. */
const reach = (x: World) => { x.act({ type: "goal.reach", id: "g1", withOpen: true }); expect(goal(x).state).toBe("reached"); };
const reopened = (x: World) => goal(x).history.filter((h) => h.text.startsWith("Goal reopened"));

/** g1 with one task, done, and reached. */
function reached() {
  const x = world();
  x.act({ type: "goal.create", text: "Ship", horizon: "day" });
  x.act({ type: "task.create", title: "T", goal: "g1" });
  x.act({ type: "task.done", id: "t1" });
  reach(x);
  return x;
}

describe("goal.reopen", () => {
  it.each([["goal.reach", "reached"], ["goal.let-go", "let-go"], ["goal.delete", "deleted"]] as const)("undoes %s", (close, _state) => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    x.act({ type: close, id: "g1" });
    x.act({ type: "goal.reopen", id: "g1" });
    expect(goal(x).state).toBe("open");
    expect(goal(x).history.at(-1)!.text).toBe("Goal reopened");
  });

  it("is refused for an open goal", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    expect(() => x.act({ type: "goal.reopen", id: "g1" })).toThrow("goal g1 is open already");
  });

  it("is the operator's: the commander quotes them, a captain is refused", () => {
    const x = reached();
    x.act({ type: "task.create", title: "C", difficulty: "hard", start: true });
    x.run("t2");
    expect(() => x.act({ type: "goal.reopen", id: "g1" }, captain("t2"))).toThrow(/refused/);
    expect(() => x.act({ type: "goal.reopen", id: "g1" }, CMD)).toThrow(/operator's/);
    x.act({ type: "goal.reopen", id: "g1" }, { ...CMD, word: "open it again" });
    expect(goal(x).state).toBe("open");
  });

  it("brings a goal whose period is over back late, with its old deadline", () => {
    const x = reached();
    const deadline = goal(x).deadline;
    x.w.now += 3 * 86_400_000;
    x.act({ type: "goal.reopen", id: "g1" });
    expect(goal(x)).toMatchObject({ state: "open", deadline, leftOver: true });
  });
});

describe("a reopened task of a reached goal", () => {
  it.each([
    ["task.reopen by the operator", (x: World) => x.act({ type: "task.reopen", id: "t1" })],
    ["a move by the commander", (x: World) => x.act({ type: "task.move", id: "t1", to: "backlog" }, CMD)],
  ])("reopens the goal by itself: %s", (_name, how) => {
    const x = reached();
    how(x);
    expect(goal(x)).toMatchObject({ state: "open", linked: 1, done: 0 });
    expect(reopened(x).map((h) => h.text)).toEqual(['Goal reopened, as t1 "T" was reopened']);
  });

  it("reopens it for a captain that reopens its own card, and a parent with its children reopens it once", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1" });
    x.run("t1");
    x.act({ type: "task.create", title: "kid", parent: "t1" }, captain("t1"));
    x.act({ type: "task.drop", id: "t1" });
    reach(x);
    x.act({ type: "task.reopen", id: "t1" }, captain("t1"));
    expect(goal(x).state).toBe("open");
    expect(reopened(x)).toHaveLength(1);
  });

  it("reopens it for a child, and for an undone drop", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1" });
    x.run("t1");
    x.act({ type: "task.create", title: "kid", parent: "t1" }, captain("t1"));
    x.act({ type: "task.done", id: "t2" });
    reach(x);
    x.act({ type: "task.reopen", id: "t2" }, captain("t1"));
    expect(goal(x).state).toBe("open");
    x.act({ type: "task.drop", id: "t2" });
    reach(x);
    x.act({ type: "task.undo-drop", id: "t2" });
    expect(goal(x).state).toBe("open");
  });

  it("reopens it when a captain sends a done child more work", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1" });
    x.run("t1");
    x.act({ type: "task.create", title: "kid", parent: "t1" }, captain("t1"));
    x.run("t2", "crew");
    x.act({ type: "task.done", id: "t2" });
    reach(x);
    x.engine.internal.captainSent("alpha", "t2", "one more thing", captain("t1"), x.w.now);
    expect(goal(x).state).toBe("open");
  });

  it.each([["goal.let-go", "let-go"], ["goal.delete", "deleted"]] as const)("leaves a goal after %s closed", (close, state) => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    x.act({ type: "task.create", title: "T", goal: "g1" });
    x.act({ type: "task.done", id: "t1" });
    x.act({ type: close, id: "g1" });
    x.act({ type: "task.reopen", id: "t1" }, OP);
    expect(goal(x).state).toBe(state);
  });
});

describe("what a session at work is told", () => {
  function atWork() {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1" });
    x.run("t1");
    delivered(x, "t1");
    return x;
  }

  it.each([
    ["goal.reach", 'The goal "Ship" was marked reached. Go on with your task unless you are told otherwise.'],
    ["goal.let-go", 'The goal "Ship" was let go. Go on with your task unless you are told otherwise.'],
    ["goal.delete", 'The goal "Ship" was deleted. Go on with your task unless you are told otherwise.'],
  ] as const)("after %s, once; and that it is open again", (close, text) => {
    const x = atWork();
    if (close === "goal.reach") reach(x);
    else x.act({ type: close, id: "g1" });
    expect(told(x, "t1")).toEqual([text]);
    delivered(x, "t1");
    x.act({ type: "goal.reopen", id: "g1" });
    expect(told(x, "t1")).toEqual([expect.stringMatching(/^The goal "Ship" is open again\. Goal: "Ship" \(today/)]);
  });

  it("says it has no goal only when the task was taken off it", () => {
    const x = atWork();
    reach(x);
    delivered(x, "t1");
    x.act({ type: "task.link", id: "t1", goal: null });
    expect(told(x, "t1")).toEqual(["This task no longer has a goal."]);
  });

  it("tells a task started under a reached goal about it", () => {
    const x = reached();
    x.act({ type: "goal.reopen", id: "g1" });
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1" });
    reach(x);
    x.run("t2");
    expect(x.engine.tells(x.get("t2"))).toBe('Goal: "Ship" was marked reached. Go on with this task unless you are told otherwise.');
    expect(x.card("t2").tells).toBe(x.engine.tells(x.get("t2")));
    expect(told(x, "t2")).toEqual([]);
  });
});
