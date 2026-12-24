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
    expect(x.get("t1").messages.at(-1)!.text).toBe('The goal "Finish the four screens" was let go. Go on with your task unless you are told otherwise.');
    const g = x.board().goals[0];
    expect(g.state).toBe("let-go");
    expect(g.history.map((h) => h.text)).toEqual(["Goal for this week created", "Task created with it (t1 Returns)", "Goal let go"]);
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

  describe("when a project joins or leaves a group", () => {
    /** Two projects alone, each with a goal and a task on it, as the daemon has seen them. */
    function apart() {
      const x = world();
      Object.assign(x.w.group, { alpha: "project:alpha", beta: "project:beta" });
      const sync = () => { for (const p of ["alpha", "beta"]) x.engine.internal.syncScope(p); };
      sync();
      for (const p of ["alpha", "beta"]) {
        const g = x.act({ type: "goal.create", text: `Goal of ${p}`, horizon: "week" }, OP, p).goal!;
        x.act({ type: "task.create", title: `Task of ${p}`, goal: g.id }, OP, p);
      }
      const goalOf = (p: string) => { const b = x.board(["alpha", "beta"]); const t = b.tasks.find((c) => c.project === p)!; return b.goals.find((g) => g.id === t.goalId)?.text; };
      return { ...x, sync, goalOf };
    }
    it("ids are unique over all scopes", () => {
      const x = apart();
      expect([x.store.goals("project:alpha")[0].id, x.store.goals("project:beta")[0].id]).toEqual(["g1", "g2"]);
      expect(() => x.act({ type: "task.create", title: "x", goal: "g2" }, OP, "alpha")).toThrow(/no goal 'g2'/);
    });
    it("joining takes the goals along: ids, links and history stay, with an event, and nobody is told anything new", () => {
      const x = apart();
      x.act({ type: "task.start", id: "t1", as: "captain" }); x.run("t1");
      expect(x.get("t1").messages).toEqual([]);
      Object.assign(x.w.group, { alpha: "group:shop", beta: "group:shop" });
      x.sync();
      expect(x.store.goals("group:shop").map((g) => [g.id, g.text])).toEqual([["g1", "Goal of alpha"], ["g2", "Goal of beta"]]);
      expect([x.store.goals("project:alpha"), x.store.goals("project:beta")]).toEqual([[], []]);
      expect([x.goalOf("alpha"), x.goalOf("beta")]).toEqual(["Goal of alpha", "Goal of beta"]);
      expect(x.card("t1").tells).toContain("Goal of alpha");
      expect(x.get("t1").messages).toEqual([]);
      expect(x.store.goals("group:shop")[0].history.at(-1)).toMatchObject({ text: "Goal went with alpha to the group shop", by: { role: "daemon" } });
      expect(x.store.events("alpha", { goal: "g1" }).at(-1)!.kind).toBe("goal.moved");
      expect(x.act({ type: "goal.create", text: "Launch the store", horizon: "month" }).goal!.id).toBe("g3");
      expect(x.goalOf("alpha")).toBe("Goal of alpha");
      x.sync(); // once is enough
      expect(x.store.goals("group:shop")).toHaveLength(3);
    });
    it("leaving a group others still use: its tasks keep their goal, as a copy, and the group keeps its own", () => {
      const x = world();
      x.engine.internal.syncScope("alpha"); x.engine.internal.syncScope("beta");
      x.act({ type: "goal.create", text: "Shared", horizon: "week" }); x.act({ type: "goal.create", text: "Of beta only", horizon: "week" });
      x.act({ type: "task.create", title: "A", goal: "g1" }); x.act({ type: "task.create", title: "B", goal: "g1" }, OP, "beta");
      x.w.group.alpha = "project:alpha";
      x.engine.internal.syncScope("alpha"); x.engine.internal.syncScope("beta");
      expect(x.store.goals("project:alpha").map((g) => [g.id, g.text])).toEqual([["g3", "Shared"]]);
      expect([x.get("t1").goal, x.get("t1", "beta").goal]).toEqual(["g3", "g1"]);
      expect(x.store.goals("group:shop").map((g) => g.id)).toEqual(["g1", "g2"]);
      x.act({ type: "goal.edit", id: "g3", text: "Mine now" });
      expect(x.store.goals("group:shop")[0].text).toBe("Shared");
    });
    it("the last project to leave takes the goals with it, closed ones too", () => {
      const x = world();
      x.w.group.beta = "project:beta";
      x.engine.internal.syncScope("alpha");
      x.act({ type: "goal.create", text: "Open", horizon: "week" }); x.act({ type: "goal.create", text: "Won", horizon: "day" }); x.act({ type: "goal.reach", id: "g2" });
      x.w.group.alpha = "project:alpha";
      x.engine.internal.syncScope("alpha");
      expect(x.store.goals("project:alpha").map((g) => [g.id, g.state])).toEqual([["g1", "open"], ["g2", "reached"]]);
      expect(x.store.goals("group:shop")).toEqual([]);
    });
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
