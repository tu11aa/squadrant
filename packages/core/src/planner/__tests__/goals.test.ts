import { describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { addDays, parseDay, periodEnd, sayDay } from "../days.js";
import { statusText } from "../status-text.js";
import { captain, CMD, OP, world } from "./helpers.js";

describe("periods", () => {
  it("a week ends on Friday, and on Sunday from Saturday on; a month on its last day", () => {
    expect(periodEnd("day", "2026-12-23")).toBe("2026-12-23");
    expect(periodEnd("week", "2026-12-21")).toBe("2026-12-25");
    expect(periodEnd("week", "2026-12-25")).toBe("2026-12-25");
    expect(periodEnd("week", "2026-12-26")).toBe("2026-12-27");
    expect(periodEnd("week", "2026-12-27")).toBe("2026-12-27");
    expect(periodEnd("month", "2027-02-03")).toBe("2027-02-28");
  });
  it("knows real days only", () => {
    expect(() => parseDay("2026-02-30")).toThrow();
    expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
    expect(sayDay("2026-12-25", "2026-12-23")).toBe("Fri 25 Dec");
  });
});

describe("goals", () => {
  function linked() {
    const x = world();
    x.act({ type: "goal.create", text: "Finish the four screens", horizon: "week" });
    x.act({ type: "task.create", title: "Returns", start: true, difficulty: "hard", goal: "g1" });
    x.run("t1");
    x.engine.internal.crewStarting({ project: "alpha", parent: "t1", title: "List", text: "List", step: "1", by: captain("t1") });
    x.run("t2", "crew");
    return x;
  }

  it("the captain and its crews are told the goal and the deadline; a task without a goal gets no line", () => {
    const x = linked();
    const line = 'Goal: "Finish the four screens" (this week, by Fri 25 Dec, 2 days left; 0 of 1 linked tasks done). Fit the scope to the time, and ask before adding what the goal does not need.';
    expect([x.card("t1").tells, x.card("t2").tells]).toEqual([line, line]);
    x.act({ type: "task.create", title: "Other", start: true, difficulty: "hard" });
    expect(x.card("t3").tells).toBeUndefined();
  });

  it("moving the goal tells every session once, with the new date", () => {
    const x = linked();
    expect(x.get("t1").messages).toEqual([]); // the brief already had it
    x.act({ type: "goal.edit", id: "g1", horizon: "month" }, CMD);
    for (const id of ["t1", "t2"]) expect(x.get(id).messages).toEqual([expect.objectContaining({ kind: "goal", state: "pending", text: expect.stringContaining("this month, by Thu 31 Dec") })]);
    x.act({ type: "goal.edit", id: "g1", text: "Finish three screens" }, CMD); // not delivered yet: one message, not two
    expect(x.get("t1").messages.map((m) => m.text)).toEqual([expect.stringContaining("three screens")]);
    x.act({ type: "task.create", title: "Unrelated" });
    expect(x.get("t1").messages).toHaveLength(1);
  });

  it("a due date of one task is told to that task only", () => {
    const x = linked();
    x.act({ type: "task.due", id: "t2", due: "2026-12-23" });
    expect(x.get("t2").messages.at(-1)!.text).toContain("This task is due today.");
    expect(x.get("t1").messages).toEqual([]);
  });

  it("letting go tells the sessions that the goal is gone and keeps the tasks and the history", () => {
    const x = linked();
    expect(() => x.act({ type: "goal.let-go", id: "g1" }, CMD)).toThrow(/own words/);
    const r = x.act({ type: "goal.let-go", id: "g1" });
    expect(r.message).toBe("Goal let go. Its 1 task stays.");
    expect(x.get("t1").messages.at(-1)!.text).toBe("This task no longer has a goal.");
    const g = x.board().goals[0];
    expect(g.state).toBe("let-go");
    expect(g.history.map((h) => h.text)).toEqual(["Goal for this week created", "Goal let go"]);
  });

  it("an unfinished goal of yesterday is offered, never rolled by itself", () => {
    const x = world();
    x.act({ type: "goal.create", text: "Ship it", horizon: "day" });
    x.w.now += 86_400_000;
    expect(x.board().goals[0]).toMatchObject({ leftOver: true, daysLeft: -1, state: "open", deadline: "2026-12-23" });
    expect(statusText(x.board())).toMatch(/Left over from an earlier period: carry over or let go\? \(1\)\n  g1 "Ship it" by yesterday/);
    x.act({ type: "goal.carry", id: "g1" }, { ...CMD, word: "carry it" });
    expect(x.board().goals[0]).toMatchObject({ leftOver: false, carried: 1, deadline: "2026-12-24" });
  });

  it("projects of a group share goals; a project alone has its own", () => {
    const x = linked();
    x.act({ type: "task.create", title: "B", goal: "g1" }, OP, "beta");
    expect(x.board(["alpha", "beta"]).goals[0].linked).toBe(2);
    expect(() => x.act({ type: "task.create", title: "S", goal: "g1" }, OP, "solo")).toThrow(/no goal 'g1'/);
  });

  it("a captain does not touch goals", () => {
    const x = linked();
    expect(() => x.act({ type: "goal.edit", id: "g1", text: "x" }, captain("t1"))).toThrow(/refused/);
    expect(() => x.act({ type: "task.link", id: "t1", goal: null }, captain("t1"))).toThrow(/refused/);
  });

  it("goals are the operator's document: an unreadable file is never written over", () => {
    const x = linked();
    const file = join(x.root, "docs", "goals", "group-shop.json");
    expect(existsSync(file)).toBe(true);
    writeFileSync(file, "{ broken");
    expect(() => x.act({ type: "goal.create", text: "New", horizon: "day" })).toThrow(/cannot be read/);
    expect(readFileSync(file, "utf-8")).toBe("{ broken");
  });
});
