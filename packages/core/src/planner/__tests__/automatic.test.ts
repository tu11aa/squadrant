// t35: every row of "what automatic mode decides", as rules on records.
import { describe, expect, it } from "vitest";
import type { PlannerActor, PlannerTask } from "@squadrant/shared";
import { autoPlan } from "../automatic.js";
import { captain, REVIEWED, world } from "./helpers.js";

const AUTO: PlannerActor = { role: "daemon", via: "automatic" };

/** Goal g1: t1 and t2, then t3. Goal g2: t4. Both may go; alpha is on Automatic. */
function running(beta = false) {
  const x = world();
  x.w.workflow = REVIEWED;
  for (const title of ["One", "Two", "Three", "Four"]) x.act({ type: "task.create", title, difficulty: "hard", why: "x" });
  if (beta) x.act({ type: "task.create", title: "Other", difficulty: "easy", why: "x" }, undefined, "beta");
  for (const text of ["First", "Second"]) x.act({ type: "goal.create", text, horizon: "week" });
  x.act({ type: "goal.order", id: "g1", order: beta ? "t1 beta/t1 > t3" : "t1 t2 > t3" });
  x.act({ type: "goal.order", id: "g2", order: "t4" });
  for (const id of ["g1", "g2"]) x.act({ type: "goal.include", id, go: true });
  x.act({ type: "mode.set", mode: "automatic" });
  const tasks = () => ["alpha", "beta"].flatMap((p) => x.store.list(p));
  const view = (t: PlannerTask) => { const c = x.board(["alpha", "beta"]).tasks.find((c) => c.project === t.project && c.id === t.id)!; return { light: c.light, column: c.column, ...(c.waiting ? { waiting: c.waiting } : {}) }; };
  const plan = () => autoPlan({ now: x.w.now, goals: x.store.goals("group:shop").filter((g) => g.state === "open" && g.run?.goAt), tasks: tasks(), view, automatic: (p) => x.store.meta(p).mode?.is === "automatic" });
  const steps = () => { const p = plan(); return [p.active?.id, ...p.steps.map((s) => `${s.do} ${s.project === "alpha" ? "" : `${s.project}/`}${s.task}${s.do === "park" ? `: ${s.reason}` : ""}`)]; };
  /** Started, its session up. */
  const up = (id: string) => { x.engine.apply("alpha", { type: "task.start", id }, AUTO); x.run(id); };
  const finish = (id: string) => x.act({ type: "report.finished", id, note: "built" }, captain(id));
  const done = (id: string) => x.act({ type: "task.done", id, noWorkflow: true });
  const park = (id: string) => x.engine.apply("alpha", { type: "task.park", id, reason: "stuck" }, AUTO);
  return { ...x, plan, steps, up, finish, done, park };
}

describe("starting", () => {
  it("begins with the first phase of the first goal, and nothing else", () => {
    expect(running().steps()).toEqual(["g1", "start t1", "start t2"]);
  });
  it("goes on with the next phase when the one before is done, not when it is finished", () => {
    const x = running();
    x.up("t1"); x.up("t2");
    expect(x.steps()).toEqual(["g1"]);
    x.finish("t1"); x.finish("t2");
    expect(x.steps()).toEqual(["g1", "done t1", "done t2"]);
    x.done("t1");
    expect(x.steps()).toEqual(["g1", "done t2"]);
    x.done("t2");
    expect(x.steps()).toEqual(["g1", "start t3"]);
  });
  it("takes the next goal when the first is done", () => {
    const x = running();
    for (const id of ["t1", "t2", "t3"]) { x.up(id); x.finish(id); x.done(id); }
    expect(x.steps()).toEqual(["g2", "start t4"]);
    x.up("t4"); x.finish("t4"); x.done("t4");
    expect(x.steps()).toEqual([undefined]);
  });
  it("leaves alone what is being started, what stops, and what the operator put back", () => {
    const x = running();
    x.engine.apply("alpha", { type: "task.start", id: "t1" }, AUTO);
    expect(x.steps()).toEqual(["g1", "start t2"]);
    x.up("t2");
    x.act({ type: "task.move", id: "t2", to: "backlog" });
    expect(x.steps()).toEqual(["g1"]);
  });
  it("starts a card that nobody judged in time, so that it does not hold its goal", () => {
    const x = running();
    x.act({ type: "goal.exclude", id: "g1" });
    const t = x.get("t4"); delete t.difficulty; x.store.put(t);
    x.act({ type: "task.start", id: "t4" });
    expect(x.steps()).toEqual(["g2"]);
    x.engine.internal.stepFailed("alpha", "t4", "judge", "the commander did not answer");
    expect(x.steps()).toEqual(["g2", "start t4"]);
  });
  it("does not start a goal that has no go", () => {
    const x = running();
    x.act({ type: "goal.exclude", id: "g1" });
    x.act({ type: "goal.include", id: "g1", before: "g2" });
    expect(x.steps()).toEqual(["g2", "start t4"]);
  });
});

describe("a parked card", () => {
  it("holds the later phases of its goal, not the cards beside it; then the next goal is taken", () => {
    const x = running();
    x.up("t1"); x.up("t2"); x.park("t1");
    expect(x.steps()).toEqual(["g1"]);
    x.finish("t2"); x.done("t2");
    expect(x.steps()).toEqual(["g2", "start t4"]);
  });
  it("does not stop the cards of the next goal when its own goal becomes active again", () => {
    const x = running();
    x.up("t1"); x.up("t2"); x.park("t1"); x.finish("t2"); x.done("t2"); x.up("t4");
    x.engine.internal.operatorTyped("alpha", "t1", "go on", x.w.now + 1);
    expect(x.steps()).toEqual(["g1"]);
    x.finish("t4");
    expect(x.steps()).toEqual(["g1", "done t4"]);
  });
});

describe("what waits for the operator", () => {
  it("a plan is reviewed, and accepted when that passed", () => {
    const x = running(); x.up("t1"); x.up("t2");
    x.act({ type: "report.plan-ready", id: "t1", note: "this way" }, captain("t1"));
    expect(x.steps()).toEqual(["g1", "review t1"]);
    // Not even when something else asks for it: the door wants the review of this very plan (t57).
    expect(() => x.engine.apply("alpha", { type: "task.accept-plan", id: "t1" }, AUTO)).toThrow("its plan was not reviewed");
    x.engine.internal.planReviewing("alpha", "t1");
    expect(x.steps()).toEqual(["g1"]);
    x.engine.internal.planReviewed("alpha", "t1", x.get("t1").plan!.at, { state: "passed", by: "claude opus" });
    expect(x.steps()).toEqual(["g1", "accept t1"]);
  });
  it("an answer about the plan before this one changes nothing while the review of this one runs (t67)", () => {
    const x = running(); x.up("t1"); x.up("t2");
    const plan = (note: string) => { x.w.now += 1000; x.act({ type: "report.plan-ready", id: "t1", note }, captain("t1")); x.engine.internal.planReviewing("alpha", "t1"); return x.get("t1").plan!.at; };
    const one = plan("one"), two = plan("two"), events = x.store.events("alpha").length;
    for (const state of ["passed", "failed", "operator", "missed"] as const) expect(x.engine.internal.planReviewed("alpha", "t1", one, { state, findings: ["old"] })).toEqual([]);
    expect(x.get("t1")).toMatchObject({ plan: { note: "two" }, planReview: { plan: two, state: "running", failed: 0, missed: 0 } });
    expect(x.store.events("alpha")).toHaveLength(events);
    expect(x.steps()).toEqual(["g1"]);
  });
  it("a question is answered, three times; one that must wait parks the card", () => {
    const x = running(); x.up("t1"); x.up("t2");
    const ask = (more = {}) => x.act({ type: "report.ask", id: "t1", question: "Blue?", ...more }, captain("t1"));
    for (let n = 0; n < 3; n++) { ask(); expect(x.steps()).toEqual(["g1", "answer t1"]); x.engine.apply("alpha", { type: "task.answer", id: "t1", text: "x" }, AUTO); }
    ask();
    expect(x.steps()).toEqual(["g1", "park t1: it asked again after 3 automatic answers: Blue?"]);
    x.act({ type: "task.answer", id: "t1", text: "Yes" }); // the operator: it counts from the start again
    ask();
    expect(x.steps()).toEqual(["g1", "answer t1"]);
    ask({ mustWait: true });
    expect(x.steps()).toEqual(["g1", "park t1: Blue?"]);
  });
  it("giving up parks the card", () => {
    const x = running(); x.up("t1"); x.up("t2");
    x.act({ type: "report.gave-up", id: "t1", reason: "no access" }, captain("t1"));
    expect(x.steps()).toEqual(["g1", "park t1: its session gave up: no access"]);
  });
  it("a step that stopped parks the card", () => {
    const x = running(); x.up("t1"); x.up("t2"); x.finish("t1");
    const t = x.get("t1");
    t.finishing = { at: 1, by: AUTO, steps: [{ name: "Merge", run: "false", timeoutMs: 1, state: "failed", reason: "exit 1", at: 2 }] };
    x.store.put(t);
    expect(x.steps()).toEqual(["g1", "park t1: Merge: exit 1"]);
  });
  it("a crew's question that its captain passed up parks the captain's card, until the operator types there", () => {
    const x = running(); x.up("t1"); x.up("t2");
    x.engine.internal.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", by: captain("t1") }); x.run("t5", "crew");
    x.act({ type: "report.ask", id: "t5", question: "Drop it?" }, { role: "crew", via: "cli", task: "t5" });
    expect(x.steps()).toEqual(["g1"]);
    x.act({ type: "report.pass-up", id: "t5" }, captain("t1"));
    expect(x.steps()).toEqual(["g1", 'park t1: its crew t5 "Kid" asks: Drop it?']);
    x.engine.internal.operatorTyped("alpha", "t1", "no, keep it", x.w.now + 5);
    expect(x.steps()).toEqual(["g1"]);
  });
  it("a dialog, a lost session and a silent captain are for the patrol, not decided here", () => {
    const x = running(); x.up("t1"); x.up("t2");
    x.w.lights.t1 = "needs"; x.w.lights.t2 = "closed";
    expect(x.steps()).toEqual(["g1"]);
  });
});

describe("a goal of a group", () => {
  it("leaves the cards of a project that is not on Automatic to the operator, and they hold the later phases", () => {
    const x = running(true);
    expect(x.steps()).toEqual(["g1", "start t1"]);
    x.up("t1"); x.finish("t1"); x.done("t1");
    expect(x.steps()).toEqual(["g2", "start t4"]);
  });
});
