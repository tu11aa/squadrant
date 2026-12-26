// #1342: a goal holds a simple plan. A phase is the step of a goal's own cards; nothing starts by itself.
import { describe, expect, it } from "vitest";
import { goalLine, phaseLines, statusText } from "../status-text.js";
import { captain, CMD, OP, world } from "./helpers.js";

type World = ReturnType<typeof world>;
const goal = (x: World) => x.board().goals[0];
const phases = (x: World) => goal(x).phases?.map((p) => `${p.n} ${p.state}: ${p.cards.map((c) => c.id + (c.through ? "✓" : "")).join(" ")}`);
const news = (x: World) => x.engine.internal.phasesReady("alpha").map((r) => `${r.goal.id} ${r.phase.n}`);
const waiting = (x: World) => statusText(x.board()).split("\n\n").find((s) => s.startsWith("Waiting for you")) ?? "";

/** A goal and `n` easy cards that belong to it. */
function withCards(n: number) {
  const x = world();
  x.act({ type: "goal.create", text: "Ship", horizon: "week" });
  for (let i = 1; i <= n; i++) x.act({ type: "task.create", title: `T${i}`, difficulty: "easy", goal: "g1" });
  return x;
}
/** The example of the issue: three side by side, then two, then one. */
function planned() {
  const x = withCards(6);
  x.act({ type: "goal.order", id: "g1", order: "t1 t2 t3 > t4 t5 > t6" });
  return x;
}
const work = (x: World, ...ids: string[]) => { for (const id of ids) x.run(id, "crew"); };
const finish = (x: World, ...ids: string[]) => { for (const id of ids) x.act({ type: "report.finished", id, note: "ok" }, { role: "crew", via: "mcp", task: id }); };

describe("the phases of a goal", () => {
  it("are not there without a plan", () => {
    const x = withCards(2);
    expect(goal(x)).not.toHaveProperty("phases");
    expect(goalLine(goal(x), x.board().today)).not.toContain("phase");
    expect(news(x)).toEqual([]);
  });

  it("go from ready over running to through, and the next one waits until then", () => {
    const x = planned();
    expect(phases(x)).toEqual(["1 ready: t1 t2 t3", "2 waits: t4 t5", "3 waits: t6"]);
    x.act({ type: "goal.start", id: "g1" });
    expect(phases(x)![0]).toBe("1 running: t1 t2 t3");
    work(x, "t1", "t2", "t3");
    finish(x, "t1", "t2");
    expect(phases(x)).toEqual(["1 running: t1✓ t2✓ t3", "2 waits: t4 t5", "3 waits: t6"]);
    // Finished is enough: the operator has not said done.
    finish(x, "t3");
    expect(phases(x)).toEqual(["1 through: t1✓ t2✓ t3✓", "2 ready: t4 t5", "3 waits: t6"]);
    x.act({ type: "task.redo", id: "t2" });
    expect(phases(x)).toEqual(["1 running: t1✓ t2 t3✓", "2 waits: t4 t5", "3 waits: t6"]);
  });

  it("leave out dropped cards, child tasks and cards without a phase", () => {
    const x = planned();
    x.act({ type: "task.create", title: "aside", goal: "g1" });
    x.act({ type: "task.start", id: "t1", as: "captain" });
    x.run("t1");
    x.act({ type: "task.create", title: "kid", parent: "t1", step: "2" }, captain("t1"));
    for (const id of ["t2", "t3"]) x.act({ type: "task.drop", id });
    x.act({ type: "task.done", id: "t1" });
    expect(phases(x)).toEqual(["1 through: t1✓", "2 ready: t4 t5", "3 waits: t6"]);
  });

  it("stay startable when a card of them was started early", () => {
    const x = planned();
    x.act({ type: "task.start", id: "t4" });
    expect(phases(x)![1]).toBe("2 waits: t4 t5");
    for (const id of ["t1", "t2", "t3"]) x.act({ type: "task.done", id });
    expect(phases(x)![1]).toBe("2 ready: t4 t5");
    expect(x.act({ type: "goal.start", id: "g1" }).effects.map((e) => "task" in e && e.task)).toEqual(["t5"]);
  });
});

describe("goal.order", () => {
  it("writes the whole plan: links what is not linked, and takes the phase off what is not named", () => {
    const x = planned();
    x.act({ type: "task.create", title: "new" });
    const reply = x.act({ type: "goal.order", id: "g1", order: "t7, t1 > t2" }, CMD);
    expect(phases(x)).toEqual(["1 ready: t1 t7", "2 waits: t2"]);
    expect(x.get("t7").goal).toBe("g1");
    expect([x.get("t3").step, x.get("t3").goal]).toEqual([undefined, "g1"]);
    expect(reply.message).toContain("Not in the plan: t3, t4, t5, t6");
    expect(goal(x).history.at(-1)!.text).toBe("Plan: t7 t1 > t2");
  });

  it("clears the plan with none", () => {
    const x = planned();
    x.act({ type: "goal.order", id: "g1", order: "none" });
    expect(goal(x)).not.toHaveProperty("phases");
    expect(goal(x).linked).toBe(6);
  });

  it.each([
    ["an unknown card", "t1 > t99", "no task 't99'"],
    ["a card named twice", "t1 > t2 t1", "t1 is named twice"],
    ["an empty phase", "t1 > > t2", "phase 2 is empty"],
    ["a child task", "t8", "t8 is a child task"],
    ["a dropped card", "t6", "t6 is dropped"],
    ["a card of another goal", "t1 > t9", 't9 belongs to the goal "Other"'],
    ["a done card of no goal", "t10", "t10 is done"],
    ["a project outside the group", "solo/t1", "solo does not share this goal"],
  ])("changes nothing with %s", (_name, order, why) => {
    const x = withCards(7);
    x.act({ type: "task.start", id: "t7", as: "captain" });
    x.run("t7");
    x.act({ type: "task.create", title: "kid", parent: "t7" }, captain("t7")); // t8
    x.act({ type: "task.drop", id: "t6" });
    x.act({ type: "goal.create", text: "Other", horizon: "week" });
    x.act({ type: "task.create", title: "elsewhere", goal: "g2" }); // t9
    x.act({ type: "task.create", title: "over" }); // t10
    x.act({ type: "task.done", id: "t10" });
    expect(() => x.act({ type: "goal.order", id: "g1", order })).toThrow(why);
    expect(goal(x)).not.toHaveProperty("phases");
  });

  it("takes cards of the other projects of the group", () => {
    const x = withCards(1);
    x.act({ type: "task.create", title: "B", difficulty: "easy" }, OP, "beta");
    x.act({ type: "goal.order", id: "g1", order: "t1 > beta/t1" });
    x.act({ type: "task.done", id: "t1" });
    const reply = x.act({ type: "goal.start", id: "g1" });
    expect(reply.effects).toEqual([{ kind: "start", project: "beta", task: "t1" }]);
    expect(reply.message).toContain("beta/t1");
  });

  it("is the operator's and the commander's, like a card's phase", () => {
    const x = planned();
    x.act({ type: "task.start", id: "t1", as: "captain" });
    x.run("t1");
    expect(() => x.act({ type: "goal.order", id: "g1", order: "none" }, captain("t1"))).toThrow("operator's word");
    expect(() => x.act({ type: "goal.start", id: "g1" }, captain("t1"))).toThrow("operator's word");
    expect(() => x.act({ type: "task.edit", id: "t1", step: "2" }, captain("t1"))).toThrow("phase");
    x.act({ type: "task.create", title: "kid", parent: "t1" }, captain("t1"));
    x.act({ type: "task.edit", id: "t7", step: "2.1" }, captain("t1")); // the step of its own plan
    expect(x.get("t7").step).toBe("2.1");
  });
});

describe("the phase of one card", () => {
  it("is set and cleared by task.edit", () => {
    const x = planned();
    x.act({ type: "task.edit", id: "t6", step: "2" });
    expect(phases(x)![1]).toBe("2 waits: t4 t5 t6");
    x.act({ type: "task.edit", id: "t6", step: null });
    expect(phases(x)).toEqual(["1 ready: t1 t2 t3", "2 waits: t4 t5"]);
    expect(() => x.act({ type: "task.edit", id: "t6", step: "later" })).toThrow("whole number");
    expect(() => x.act({ type: "task.create", title: "x", goal: "g1", step: "later" })).toThrow("whole number");
    expect(x.act({ type: "task.create", title: "seven", goal: "g1", step: "2" }).task!.step).toBe("2");
    x.act({ type: "task.drop", id: "t7" });
    x.act({ type: "task.create", title: "no goal" });
    expect(() => x.act({ type: "task.edit", id: "t8", step: "1" })).toThrow("no goal");
  });

  it("goes when the card changes its goal", () => {
    const x = planned();
    x.act({ type: "goal.create", text: "Other", horizon: "week" });
    x.act({ type: "task.link", id: "t4", goal: "g2" });
    x.act({ type: "task.link", id: "t5", goal: null });
    expect([x.get("t4").step, x.get("t5").step]).toEqual([undefined, undefined]);
  });
});

describe("goal.start", () => {
  it("starts every backlog card of the ready phase, captain or crew as judged", () => {
    const x = planned();
    x.act({ type: "task.edit", id: "t2", difficulty: "hard" });
    x.act({ type: "task.create", title: "unjudged" });
    x.act({ type: "goal.order", id: "g1", order: "t1 t2 t7 > t4" });
    const reply = x.act({ type: "goal.start", id: "g1" });
    expect(reply.effects).toEqual([{ kind: "start", project: "alpha", task: "t1" }, { kind: "start", project: "alpha", task: "t2" }, { kind: "judge", project: "alpha", task: "t7" }]);
    expect([x.get("t1").stage, x.get("t2").stage, x.get("t7").stage]).toEqual(["progress", "planning", "backlog"]);
    expect(reply.message).toContain('Phase 1 of "Ship" is being started: t1 "T1", t2 "T2", t7 "unjudged".');
    expect(goal(x).history.at(-1)!.text).toBe("Phase 1 started (t1, t2, t7)");
    expect(phases(x)![0]).toBe("1 running: t1 t2 t7");
  });

  it("is refused, naming the open cards, when no phase is ready", () => {
    const x = planned();
    x.act({ type: "goal.start", id: "g1" });
    expect(() => x.act({ type: "goal.start", id: "g1" })).toThrow('phase 1 is not through yet: t1 "T1", t2 "T2", t3 "T3"');
    for (const id of ["t1", "t2", "t3", "t4", "t5", "t6"]) x.act({ type: "task.done", id });
    expect(() => x.act({ type: "goal.start", id: "g1" })).toThrow("every phase of g1 is through");
    expect(() => withCards(1).act({ type: "goal.start", id: "g1" })).toThrow("no plan");
  });
});

describe("the next phase is ready", () => {
  it("is news once, also over a restart, and never for the first phase", () => {
    const x = planned();
    expect(news(x)).toEqual([]);
    expect(waiting(x)).toBe("");
    x.act({ type: "goal.start", id: "g1" });
    work(x, "t1", "t2", "t3");
    finish(x, "t1", "t2", "t3");
    expect(waiting(x)).toContain('goal g1 "Ship": phase 2 of 3 can start: t4 "T4", t5 "T5"');
    expect(news(x)).toEqual(["g1 2"]);
    expect(news(x)).toEqual([]);
    expect(x.store.goals("group:shop")[0].phaseAt).toBe(2);
    expect(x.store.events("alpha", { goal: "g1" }).filter((e) => e.kind === "goal.phase-ready").map((e) => e.text)).toEqual(["Phase 2 can start: Ship"]);
    x.act({ type: "goal.start", id: "g1" });
    expect(waiting(x)).not.toContain("can start");
    // Put aside by the operator: they know.
    x.engine.internal.stepFailed("alpha", "t4", "start", "no");
    x.act({ type: "task.move", id: "t4", to: "backlog" });
    expect(news(x)).toEqual([]);
  });

  it("is news again when the phase before was opened again", () => {
    const x = planned();
    for (const id of ["t1", "t2"]) x.act({ type: "task.done", id });
    x.act({ type: "task.start", id: "t3" });
    work(x, "t3");
    finish(x, "t3");
    expect(news(x)).toEqual(["g1 2"]);
    x.act({ type: "task.redo", id: "t3" });
    expect(news(x)).toEqual([]);
    finish(x, "t3");
    expect(news(x)).toEqual(["g1 2"]);
  });

  it("is no news when nothing is left to start, when the plan is new, or when the goal is closed", () => {
    const early = planned();
    for (const id of ["t4", "t5"]) early.act({ type: "task.start", id });
    for (const id of ["t1", "t2", "t3"]) early.act({ type: "task.done", id });
    expect(news(early)).toEqual([]);

    const late = withCards(2);
    late.act({ type: "task.done", id: "t1" });
    expect(late.act({ type: "goal.order", id: "g1", order: "t1 > t2" }).message).toContain("Phase 2 can start");
    expect(news(late)).toEqual([]);

    const closed = planned();
    for (const id of ["t1", "t2", "t3"]) closed.act({ type: "task.done", id });
    closed.act({ type: "goal.let-go", id: "g1" });
    expect(news(closed)).toEqual([]);
    expect(waiting(closed)).toBe("");
  });
});

describe("what is said about a plan", () => {
  it("is a line per phase", () => {
    const x = planned();
    for (const id of ["t1", "t2", "t3"]) x.act({ type: "task.done", id });
    expect(goalLine(goal(x), x.board().today)).toContain("3 of 6 tasks done, phase 2 of 3 can start");
    expect(phaseLines(goal(x), "alpha")).toEqual([
      'phase 1, through: t1 "T1" ✓, t2 "T2" ✓, t3 "T3" ✓', 'phase 2, can start: t4 "T4", t5 "T5"', 'phase 3, waits: t6 "T6"',
    ]);
    x.act({ type: "goal.reach", id: "g1", withOpen: true });
    expect(goalLine(goal(x), x.board().today)).not.toContain("phase");
  });

  it("tells a session its phase and what the phase before left", () => {
    const x = planned();
    expect(x.engine.tells(x.get("t1"))).toContain("This task is in phase 1 of 3 of the goal's plan.");
    x.act({ type: "goal.start", id: "g1" });
    work(x, "t1", "t2", "t3");
    x.act({ type: "report.finished", id: "t1", note: "ok", pr: "https://github.com/a/b/pull/7" }, { role: "crew", via: "mcp", task: "t1" });
    x.act({ type: "report.finished", id: "t2", note: "ok", report: "/w/r.md" }, { role: "crew", via: "mcp", task: "t2" });
    const said = x.engine.tells(x.get("t4"))!;
    expect(said).toContain('This task is in phase 2 of 3 of the goal\'s plan. Phase 1 left: t1 "T1" (PR https://github.com/a/b/pull/7, not merged), t2 "T2" (report /w/r.md), t3 "T3" (not finished yet).');
    x.act({ type: "task.start", id: "t4" }); // early
    expect(x.card("t4").tells).toBe(x.engine.tells(x.get("t4")));
  });

  it("names the branch where there is no pull request", () => {
    const x = planned();
    x.act({ type: "task.start", id: "t1" });
    work(x, "t1");
    x.engine.apply("alpha", { type: "report.finished", id: "t1", note: "ok" }, { role: "crew", via: "mcp", task: "t1" }, { at: 1, code: true, cwd: "/w", branch: "crew/t1" });
    expect(x.engine.tells(x.get("t4"))).toContain('t1 "T1" (branch crew/t1, no PR yet)');
  });

  it("does not wake a session when only the phases moved", () => {
    const x = planned();
    x.act({ type: "goal.start", id: "g1" });
    work(x, "t1", "t2", "t3");
    x.act({ type: "goal.order", id: "g1", order: "t1 > t2 t3" });
    expect(x.get("t2").messages.filter((m) => m.kind === "goal")).toEqual([]);
  });
});
