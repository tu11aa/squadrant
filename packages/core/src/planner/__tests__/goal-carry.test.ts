// #1309: carrying a goal over moves the due dates of its open work; dates that make no sense are refused.
import { describe, expect, it } from "vitest";
import { OP, captain, world } from "./helpers.js";

type World = ReturnType<typeof world>;
const goal = (x: World) => x.board().goals[0];
const days = (x: World, n: number) => { x.w.now += n * 86_400_000; };
const add = (x: World, due?: string) => x.act({ type: "task.create", title: "T", goal: "g1", ...(due ? { due } : {}) }).task!.id;

// Today is Wednesday 2026-12-23.
describe("goal.carry", () => {
  it.each([
    // horizon, days that pass, the new last day, due dates before → after
    ["day", 1, "2026-12-24", [["2026-12-22", "2026-12-24"], ["2026-12-23", "2026-12-24"], ["2026-12-29", "2026-12-29"]]],
    ["week", 5, "2027-01-01", [["2026-12-24", "2026-12-31"], ["2026-12-25", "2027-01-01"], ["2026-12-28", "2026-12-28"], ["2026-12-01", "2026-12-28"]]],
    ["month", 10, "2027-01-31", [["2026-12-29", "2027-01-29"], ["2026-12-31", "2027-01-31"], ["2027-01-05", "2027-01-05"]]],
  ] as const)("moves the dates of a %s goal by their distance to the deadline, never before today", (horizon, pass, deadline, dates) => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon });
    const ids = dates.map(([due]) => add(x, due));
    const plain = add(x);
    days(x, pass);
    x.act({ type: "goal.carry", id: "g1" });
    expect(goal(x).deadline).toBe(deadline);
    expect(ids.map((id) => x.get(id).due)).toEqual(dates.map(([, after]) => after));
    expect(x.get(plain).due).toBeUndefined();
  });

  it("measures a goal several periods late from its old deadline", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "week" });
    add(x, "2026-12-23");
    days(x, 25); // Sunday 17 January
    x.act({ type: "goal.carry", id: "g1" });
    expect([goal(x).deadline, x.get("t1").due]).toEqual(["2027-01-17", "2027-01-17"]);
  });

  it("leaves done and dropped tasks, moves open children, with one line per moved task", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1", due: "2026-12-23" });
    x.run("t1");
    x.act({ type: "task.create", title: "open kid", parent: "t1", due: "2026-12-23" }, captain("t1"));
    x.act({ type: "task.create", title: "done kid", parent: "t1", due: "2026-12-23" }, captain("t1"));
    x.act({ type: "task.done", id: "t3" });
    add(x, "2026-12-23");
    x.act({ type: "task.done", id: "t4" });
    add(x, "2026-12-23");
    x.act({ type: "task.drop", id: "t5" });
    days(x, 1);
    const reply = x.act({ type: "goal.carry", id: "g1" });
    expect(["t1", "t2", "t3", "t4", "t5"].map((id) => x.get(id).due)).toEqual(["2026-12-24", "2026-12-24", "2026-12-23", "2026-12-23", "2026-12-23"]);
    expect(reply.message).toBe("Carried over to today, by today. 2 due dates moved with it.");
    expect(x.store.events("alpha", { task: "t2" }).filter((e) => e.kind === "task.due").map((e) => e.text)).toEqual(["Due 2026-12-24, moved with the goal"]);
  });

  it("tells a session at work once, about the goal and the date together", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    x.act({ type: "task.create", title: "P", difficulty: "hard", start: true, goal: "g1", due: "2026-12-23" });
    x.run("t1");
    days(x, 1);
    const before = x.get("t1").messages.length;
    x.act({ type: "goal.carry", id: "g1" });
    const sent = x.get("t1").messages.slice(before);
    expect(sent.map((m) => m.kind)).toEqual(["goal"]);
    expect(sent[0].text).toContain("by today");
    expect(sent[0].text).toContain("This task is due today.");
  });

  it("is refused for a goal that is not late, also a second time on one day", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    expect(() => x.act({ type: "goal.carry", id: "g1" })).toThrow("goal g1 is not late: its last day is today");
    days(x, 1);
    x.act({ type: "goal.carry", id: "g1" });
    expect(() => x.act({ type: "goal.carry", id: "g1" })).toThrow("is not late");
    expect(goal(x).carried).toBe(1);
  });
});

describe("a goal's deadline", () => {
  it("is refused in the past, on create and on edit", () => {
    const x = world();
    expect(() => x.act({ type: "goal.create", text: "Ship", horizon: "day", deadline: "2026-12-22" })).toThrow("2026-12-22 is in the past");
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    expect(() => x.act({ type: "goal.edit", id: "g1", deadline: "2026-12-01" }, OP)).toThrow("2026-12-01 is in the past");
  });

  it("can still be renamed when it is late", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship", horizon: "day" });
    days(x, 2);
    x.act({ type: "goal.edit", id: "g1", text: "Ship it" });
    expect(goal(x).text).toBe("Ship it");
  });

  it("outside its period is accepted, and the reply says so", () => {
    const x = world();
    expect(x.act({ type: "goal.create", text: "Ship", horizon: "day", deadline: "2027-03-01" }).message).toMatch(/That is after the end of today\.$/);
    expect(x.act({ type: "goal.edit", id: "g1", horizon: "week", deadline: "2027-03-01" }).message).toContain("That is after the end of this week.");
    expect(x.act({ type: "goal.create", text: "In", horizon: "week", deadline: "2026-12-24" }).message).not.toContain("after the end");
  });
});
