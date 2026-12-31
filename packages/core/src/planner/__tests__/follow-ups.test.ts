// t87: what the work of a goal left open: shown on the goal, never counted as its work, and only the operator decides on it.
import { describe, expect, it } from "vitest";
import type { PlannerTask } from "@squadrant/shared";
import { statusText, taskText } from "../status-text.js";
import { captain, CMD, world } from "./helpers.js";

type World = ReturnType<typeof world>;
const goal = (x: World, id = "g1") => x.board().goals.find((g) => g.id === id)!;
const open = (x: World, id = "g1") => goal(x, id).followUps?.map((f) => f.id);

/** A card as the daemon makes it when a review could not get a bug fixed. */
const leftBy = (x: World, of: string, title = "It is slow", more: Partial<PlannerTask> = {}) => {
  const t = x.act({ type: "task.create", title }).task!;
  x.store.put({ ...x.get(t.id), createdBy: { role: "daemon", via: "daemon" }, followUp: { of }, ...more });
  return t.id;
};
/** g1 with t1 done in phase 1, t2 its live check, done in phase 2, and a defect t3 that the live check filed. */
function checked(o: { run?: boolean } = {}) {
  const x = world();
  x.act({ type: "goal.create", text: "Ship", horizon: "week" });
  x.act({ type: "task.create", title: "Build it" });
  x.act({ type: "goal.order", id: "g1", order: "t1" });
  if (o.run) x.act({ type: "goal.include", id: "g1", go: true });
  x.act({ type: "task.done", id: "t1" });
  const t2 = x.act({ type: "task.create", title: "Live check of g1", goal: "g1", step: "2", difficulty: "easy", start: true }).task!;
  x.store.put({ ...x.get(t2.id), checksGoal: true });
  x.run("t2", "crew");
  const t3 = x.act({ type: "task.create", title: "The list jumps", ticket: null }, { role: "crew", via: "mcp", task: "t2" }).task!;
  x.act({ type: "task.done", id: "t2" });
  expect([t2.id, t3.id]).toEqual(["t2", "t3"]);
  return x;
}

describe("the follow-ups of a goal", () => {
  it("are what a review left and what its live check found, and hold nothing up", () => {
    const x = checked();
    const t4 = leftBy(x, "t1");
    expect(goal(x)).toMatchObject({ allDone: true, linked: 2, done: 2, followUps: [
      { project: "alpha", id: "t3", title: "The list jumps", says: "found by the live check t2" },
      { project: "alpha", id: t4, title: "It is slow", says: "left open by the review of t1" },
    ] });
    expect(x.card("t3").followUp).toEqual({ of: "t2", goal: "g1" });
    expect(x.card(t4).followUp).toEqual({ of: "t1", goal: "g1" });
    expect(x.card("t3").goalId).toBeUndefined();
  });
  it("are not the other ideas of a session, nor a crew's own card", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "week" });
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1" }); x.run("t1");
    x.act({ type: "task.create", title: "An idea", ticket: null }, captain("t1"));
    x.act({ type: "task.create", title: "Kid", parent: "t1" }, captain("t1"));
    expect(goal(x).followUps).toBeUndefined();
    expect(x.card("t2").followUp).toBeUndefined();
    // What the review of a child card left belongs to the goal of its parent.
    expect(open((leftBy(x, "t3"), x))).toEqual(["t4"]);
  });
  it("are counted as long as the operator has not decided: done, dropped or in another goal is decided", () => {
    const x = checked();
    const [a, b, c] = ["A", "B", "C"].map((t) => leftBy(x, "t1", t));
    x.act({ type: "goal.create", text: "Next", horizon: "month" });
    x.act({ type: "task.link", id: a, goal: "g2" }); x.act({ type: "task.done", id: b }); x.act({ type: "task.drop", id: c });
    expect(open(x)).toEqual(["t3"]);
    expect(goal(x, "g2").followUps).toBeUndefined();
    expect(x.card(a)).toMatchObject({ goalId: "g2", followUp: { of: "t1", goal: "g1" } });
    x.act({ type: "task.link", id: a, goal: null }); x.act({ type: "task.reopen", id: c });
    expect(open(x)).toEqual(["t3", a, c]);
  });
  it("follow the card they came from", () => {
    const x = world();
    x.act({ type: "goal.create", text: "One", horizon: "week" }); x.act({ type: "goal.create", text: "Two", horizon: "week" });
    x.act({ type: "task.create", title: "Work", goal: "g1" });
    const f = leftBy(x, "t1", "Slow", { followUp: { of: "t1", goal: "g1" } });
    x.act({ type: "task.link", id: "t1", goal: "g2" });
    expect([open(x), open(x, "g2")]).toEqual([undefined, [f]]);
  });
});

describe("leaving them", () => {
  it("marks the goal reached and names what stays; the goal still shows it", () => {
    const x = checked();
    const r = x.act({ type: "goal.reach", id: "g1" }, { ...CMD, word: "reached, leave it" });
    expect(r.open).toBeUndefined();
    expect(r.message).toBe('Goal reached. Left open: 1 follow-up: t3 "The list jumps".');
    expect(goal(x)).toMatchObject({ state: "reached", followUps: [{ id: "t3" }] });
    expect(goal(x).history.at(-1)!.text).toBe('Goal reached. Left open: 1 follow-up: t3 "The list jumps"');
  });
  it("names them too when open work keeps it from being reached", () => {
    const x = checked();
    x.act({ type: "task.create", title: "More", goal: "g1" });
    const r = x.act({ type: "goal.reach", id: "g1" });
    expect(r.open).toEqual(['t4 "More"']);
    expect(r.message).toContain('Its work also left open: 1 follow-up: t3 "The list jumps".');
    expect(x.act({ type: "goal.reach", id: "g1", withOpen: true }).message).toBe('Goal reached with work still open: t4 "More". Left open: 1 follow-up: t3 "The list jumps".');
  });
});

describe("moving them in", () => {
  const phases = (x: World) => goal(x).phases!.map((p) => `${p.n} ${p.state}: ${p.cards.map((c) => c.id).join(" ")}`);
  it("makes a new phase after the last one, which the others join until it is through", () => {
    const x = checked();
    const [a, b, c] = ["A", "B", "C"].map((t) => leftBy(x, "t1", t));
    const r = x.act({ type: "task.link", id: "t3", goal: "g1" });
    expect(r.message).toBe('t3 belongs to the goal "Ship", in phase 3.');
    x.act({ type: "task.link", id: a, goal: "g1" });
    expect(phases(x)).toEqual(["1 through: t1", "2 through: t2", `3 ready: t3 ${a}`]);
    expect(goal(x)).toMatchObject({ allDone: false, linked: 4, followUps: [{ id: b }, { id: c }] });
    x.act({ type: "task.done", id: "t3" }); x.act({ type: "task.done", id: a });
    x.engine.internal.phasesReady("alpha"); // the daemon looks every few seconds
    x.act({ type: "task.link", id: b, goal: "g1" });
    expect(phases(x).at(-1)).toBe(`4 ready: ${b}`);
    // Behind a phase that is planned work, not into it.
    x.act({ type: "task.create", title: "Planned", goal: "g1", step: "5" });
    x.act({ type: "task.link", id: c, goal: "g1" });
    expect(phases(x).at(-1)).toBe(`6 waits: ${c}`);
    // The operator did it just now: that the phase can start is no news.
    expect(x.engine.internal.phasesReady("alpha")).toEqual([]);
  });
  it("throws the old goal check away, so that a new one is made", () => {
    const x = checked({ run: true });
    x.engine.internal.checkAsked("alpha", "g1");
    x.act({ type: "goal.check", id: "g1", verdict: "met", text: "all holds" }, CMD);
    x.act({ type: "task.link", id: "t3", goal: "g1" });
    expect(goal(x).run).toMatchObject({ goAt: expect.any(Number) });
    expect(goal(x).run).not.toHaveProperty("check"); expect(goal(x).run).not.toHaveProperty("checkAsked");
  });
  it("does the same through the plan of the goal", () => {
    const x = checked({ run: true });
    x.engine.internal.checkAsked("alpha", "g1");
    x.act({ type: "goal.order", id: "g1", order: "t1 > t2 > t3" });
    expect(goal(x).run).not.toHaveProperty("checkAsked"); expect(open(x)).toBeUndefined();
  });
  it("opens a reached goal again, out of the run; one that was let go stays closed", () => {
    const x = checked({ run: true });
    expect(x.engine.internal.goalsAllDone("alpha")).toHaveLength(1);
    x.act({ type: "goal.reach", id: "g1" });
    const r = x.act({ type: "task.link", id: "t3", goal: "g1" });
    expect(r.message).toBe('t3 belongs to the goal "Ship", in phase 3. The goal is open again.');
    expect(goal(x)).toMatchObject({ state: "open", allDone: false });
    expect(goal(x).run).toBeUndefined(); expect(goal(x).allDoneAt).toBeUndefined();
    expect(goal(x).history.map((h) => h.text)).toContain('Goal reopened, as the follow-up t3 "The list jumps" was moved into it');
    const y = checked();
    y.act({ type: "goal.let-go", id: "g1" });
    expect(() => y.act({ type: "task.link", id: "t3", goal: "g1" })).toThrow("goal g1 is let-go");
  });
  it("is for its own follow-ups: any other card gets no phase and opens no reached goal", () => {
    const x = checked();
    x.act({ type: "task.create", title: "Other" });
    x.act({ type: "task.link", id: "t4", goal: "g1" });
    expect(x.get("t4").step).toBeUndefined();
    x.act({ type: "task.link", id: "t4", goal: null }); x.act({ type: "goal.reach", id: "g1" });
    expect(() => x.act({ type: "task.link", id: "t4", goal: "g1" })).toThrow("goal g1 is reached");
  });
  it("in a goal without a plan it is phase 1", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "week" }); x.act({ type: "task.create", title: "Work", goal: "g1" }); x.act({ type: "task.done", id: "t1" });
    const f = leftBy(x, "t1"); x.act({ type: "task.link", id: f, goal: "g1" });
    expect(x.get(f).step).toBe("1");
  });
});

describe("merging one", () => {
  it("a card without a goal takes its place; one with a goal of its own does not", () => {
    const x = checked();
    x.act({ type: "goal.create", text: "Next", horizon: "month" });
    x.act({ type: "task.create", title: "Same thing" }); x.act({ type: "task.create", title: "Planned", goal: "g2" });
    x.act({ type: "task.merge", id: "t3", into: "t4" });
    expect(open(x)).toEqual(["t4"]);
    expect(x.card("t4").followUp).toEqual({ of: "t2", goal: "g1" });
    x.act({ type: "task.merge", id: "t4", into: "t5" });
    expect(open(x)).toBeUndefined();
    expect(x.card("t5")).toMatchObject({ goalId: "g2" }); expect(x.card("t5").followUp).toBeUndefined();
  });
});

describe("in words", () => {
  it("the status says how many and which, at the goal that is done and at the card", () => {
    const x = checked();
    const text = statusText(x.board());
    expect(text).toContain('goal g1 "Ship": all its tasks are done, mark it reached? 1 follow-up stays open: t3 "The list jumps"');
    expect(text).toMatch(/g1 "Ship" by [^\n]*2 of 2 tasks done, 1 follow-up open;/);
    expect(text).toContain('  "The list jumps" [t3] (follow-up of g1)');
    expect(taskText(x.card("t3"), x.board(), [])).toContain("Follow-up of g1: found by the live check t2. The operator leaves it, moves it into the goal or drops it");
    x.act({ type: "goal.reach", id: "g1" });
    expect(statusText(x.board())).toContain('  "The list jumps" [t3] (follow-up of g1)');
  });
  it("the news that all is done brings them", () => {
    const x = checked();
    expect(x.engine.internal.goalsAllDone("alpha")).toMatchObject([{ goal: { id: "g1" }, followUps: [{ id: "t3" }] }]);
  });
});
