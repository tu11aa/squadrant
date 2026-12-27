// t35: the switch, the run list, parked cards and recorded choices. What the daemon decides by itself is in automatic.test.ts.
import { describe, expect, it } from "vitest";
import type { ControlEvent, PlannerActor } from "@squadrant/shared";
import { parseActor } from "../action.js";
import { captain, CMD, crewRecord, OP, REVIEWED, world } from "./helpers.js";

const said = (word: string): PlannerActor => ({ ...CMD, word });
const AUTO: PlannerActor = { role: "daemon", via: "automatic" };

/** Goal g1 with the plan t1 > t2, goal g2 with t3. */
function planned() {
  const x = world();
  x.w.workflow = REVIEWED;
  for (const title of ["One", "Two", "Three"]) x.act({ type: "task.create", title, difficulty: "hard", why: "x" });
  x.act({ type: "goal.create", text: "First", horizon: "week" });
  x.act({ type: "goal.create", text: "Second", horizon: "week" });
  x.act({ type: "goal.order", id: "g1", order: "t1 > t2" });
  x.act({ type: "goal.order", id: "g2", order: "t3" });
  const inRun = () => x.store.goals("group:shop").filter((g) => g.run).sort((a, b) => a.run!.place - b.run!.place).map((g) => g.id);
  const mode = () => x.store.meta("alpha").mode?.is ?? "manual";
  const last = () => x.store.events("alpha").at(-1)!;
  return { ...x, inRun, mode, last };
}

describe("the mode", () => {
  it("goes up only on the operator's word, and down also without it", () => {
    const x = planned();
    expect(() => x.act({ type: "mode.set", mode: "automatic" }, CMD)).toThrow(/operator's decision/);
    expect(() => x.act({ type: "mode.set", mode: "patrol" }, captain("t1"))).toThrow("refused");
    x.act({ type: "mode.set", mode: "automatic" }, said("I go to sleep, full drive"));
    expect(x.mode()).toBe("automatic");
    expect(x.last()).toMatchObject({ kind: "mode.changed", text: "Mode: Automatic (it was Manual)", by: { role: "operator", via: "commander", word: "I go to sleep, full drive" } });
    x.act({ type: "mode.set", mode: "patrol" }, CMD);
    expect(() => x.act({ type: "mode.set", mode: "automatic" }, CMD)).toThrow(/operator's decision/);
    x.act({ type: "mode.set", mode: "manual" }, CMD);
    expect(x.mode()).toBe("manual");
    expect(x.store.meta("alpha").mode).toBeUndefined();
  });
  it("says so when it is there already, and writes no second line", () => {
    const x = planned();
    const n = x.store.events("alpha").length;
    expect(x.act({ type: "mode.set", mode: "manual" }).message).toMatch(/already/);
    expect(x.store.events("alpha")).toHaveLength(n);
  });
  it("is not Automatic without a review step before review", () => {
    const x = planned();
    x.w.workflow = { pre: [{ name: "Push", run: "true", timeoutMs: 1 }], steps: [] };
    expect(() => x.act({ type: "mode.set", mode: "automatic" })).toThrow(/no review step[^]*review: true/);
    x.w.workflow = undefined;
    expect(() => x.act({ type: "mode.set", mode: "automatic" })).toThrow(/no review step/);
    x.act({ type: "mode.set", mode: "patrol" });
    expect(x.mode()).toBe("patrol");
  });
  it("cannot be claimed as the daemon's own decision from outside", () => {
    expect(parseActor({ role: "daemon", via: "automatic" })).toEqual({ role: "session", via: "cli" });
  });
});

describe("the run", () => {
  it("takes goals in order, and moves one that is in it", () => {
    const x = planned();
    x.act({ type: "goal.include", id: "g1" });
    x.act({ type: "goal.include", id: "g2" });
    expect(x.inRun()).toEqual(["g1", "g2"]);
    x.act({ type: "goal.include", id: "g2", before: "g1" });
    expect(x.inRun()).toEqual(["g2", "g1"]);
    x.act({ type: "goal.include", id: "g2" });
    expect(x.inRun()).toEqual(["g1", "g2"]);
    x.act({ type: "goal.exclude", id: "g1" }, CMD);
    expect(x.inRun()).toEqual(["g2"]);
    expect(() => x.act({ type: "goal.exclude", id: "g1" })).toThrow(/not in the run/);
    expect(() => x.act({ type: "goal.include", id: "g2", before: "g1" })).toThrow(/not in the run/);
  });
  it("needs the operator's word to take a goal in and to let it go off", () => {
    const x = planned();
    expect(() => x.act({ type: "goal.include", id: "g1" }, CMD)).toThrow(/operator's decision/);
    x.act({ type: "goal.include", id: "g1" }, said("do goal one tonight"));
    expect(() => x.act({ type: "goal.go", id: "g1" }, CMD)).toThrow(/operator's decision/);
    expect(x.store.goals("group:shop")[0].run?.goAt).toBeUndefined();
    x.act({ type: "goal.go", id: "g1" }, said("go"));
    expect(x.store.goals("group:shop")[0].run?.goAt).toBeGreaterThan(0);
    expect(() => x.act({ type: "goal.exclude", id: "g1" }, captain("t1"))).toThrow("refused");
  });
  it("lets no goal go off without phases", () => {
    const x = planned();
    x.act({ type: "goal.create", text: "Loose", horizon: "week" });
    expect(() => x.act({ type: "goal.include", id: "g3", go: true })).toThrow(/no plan/);
    x.act({ type: "goal.include", id: "g3" });
    expect(() => x.act({ type: "goal.go", id: "g3" })).toThrow(/no plan/);
    expect(() => x.act({ type: "goal.go", id: "g2" })).toThrow(/not in the run/);
  });
  it("does not hold a goal that is reopened", () => {
    const x = planned();
    x.act({ type: "goal.include", id: "g2", go: true });
    x.act({ type: "goal.let-go", id: "g2" });
    x.act({ type: "goal.reopen", id: "g2" });
    expect(x.inRun()).toEqual([]);
  });
});

describe("a parked card", () => {
  const parked = () => {
    const x = planned();
    x.act({ type: "task.start", id: "t1" });
    x.engine.internal.holder("alpha", "t1", { role: "captain", name: "t1", agent: "claude", sessionId: "s1", side: "t1", startedBy: OP, startedAt: x.w.now });
    x.engine.internal.stepOk("alpha", "t1", "pickup"); x.w.lights.t1 = "idle";
    x.engine.apply("alpha", { type: "task.park", id: "t1", reason: "the merge failed three times" }, AUTO);
    return x;
  };
  it("stands in Waiting for you with the reason", () => {
    const x = parked();
    expect(x.card("t1")).toMatchObject({ column: "waiting", waiting: { kind: "parked", text: "the merge failed three times" } });
    expect(x.last()).toMatchObject({ kind: "task.parked", text: "Parked: the merge failed three times", by: AUTO });
  });
  it("shows its open question in Waiting for you too, though the card is in planning", () => {
    const x = parked();
    x.act({ type: "report.ask", id: "t1", question: "Delete the old table?", mustWait: true }, captain("t1"));
    expect(x.card("t1")).toMatchObject({ column: "waiting", waiting: { kind: "question", text: "Delete the old table?" }, question: { mustWait: true } });
  });
  it("is taken up again by what the operator does with it, not by a look at its fields", () => {
    const x = parked();
    x.act({ type: "task.due", id: "t1", due: "2026-12-31" }); x.act({ type: "task.edit", id: "t1", title: "One!" });
    x.act({ type: "task.attach", id: "t1", card: "t2" }); x.act({ type: "task.attach", id: "t1", url: "https://example.com/a" }, captain("t1"));
    expect(x.get("t1").parked).toBeDefined();
    x.act({ type: "report.ask", id: "t1", question: "Which?" }, captain("t1"));
    expect(x.get("t1").parked).toBeDefined();
    x.act({ type: "task.answer", id: "t1", text: "The first" });
    expect(x.get("t1").parked).toBeUndefined();
    expect(x.store.events("alpha").some((e) => e.kind === "task.unparked")).toBe(true);
  });
  it("is taken up again by what the operator types in its tab", () => {
    const x = parked();
    x.engine.internal.operatorTyped("alpha", "t1", "go on with B", x.w.now + 1);
    expect(x.get("t1").parked).toBeUndefined();
  });
  it("is taken up again by an answer to its crew", () => {
    const x = parked();
    x.engine.internal.crewStarting({ project: "alpha", parent: "t1", title: "Kid", text: "kid", by: captain("t1") });
    x.run("t4", "crew");
    x.act({ type: "report.ask", id: "t4", question: "A or B?" }, { role: "crew", via: "cli", task: "t4" });
    x.act({ type: "report.pass-up", id: "t4" }, captain("t1"));
    expect(x.get("t1").parked).toBeDefined();
    x.act({ type: "task.answer", id: "t4", text: "A" });
    expect(x.get("t1").parked).toBeUndefined();
  });
  it("is taken up again by Try again, also when nothing failed and when it stands in the backlog", () => {
    const x = parked();
    expect(x.act({ type: "task.retry", id: "t1" }, CMD).message).toMatch(/not parked any more/);
    expect(x.get("t1").parked).toBeUndefined();
    x.act({ type: "task.park", id: "t2", reason: "not yet" });
    x.act({ type: "task.retry", id: "t2" });
    expect(x.get("t2")).toMatchObject({ stage: "backlog" }); expect(x.get("t2").parked).toBeUndefined();
    expect(() => x.act({ type: "task.retry", id: "t2" })).toThrow(/no step of t2 failed/);
  });
  it("is taken up again by a move back to In progress, not by its own session's", () => {
    const x = parked();
    const t = x.get("t1"); t.stage = "progress"; x.store.put(t);
    expect(() => x.act({ type: "task.move", id: "t1", to: "progress" }, captain("t1"))).toThrow(/waits for the operator/);
    x.act({ type: "task.move", id: "t1", to: "progress" });
    expect(x.get("t1").parked).toBeUndefined();
  });
  it("starts afresh with what a patrol may try", () => {
    const x = parked();
    const t = x.get("t1"); t.repairs = { "session-gone": { n: 2, at: 1, told: 2 } }; x.store.put(t);
    x.act({ type: "task.retry", id: "t1" });
    expect(x.get("t1").repairs).toBeUndefined();
  });
  it("leaves nothing on a card that ended", () => {
    const x = parked();
    x.act({ type: "task.drop", id: "t1" });
    expect(x.get("t1").parked).toBeUndefined();
    expect(() => x.act({ type: "task.park", id: "t1", reason: "x" })).toThrow(/dropped/);
  });
  it("may be parked by the operator and the commander, not by its own session", () => {
    const x = planned();
    x.act({ type: "task.park", id: "t2", reason: "not yet" }, CMD);
    expect(x.get("t2").parked).toMatchObject({ reason: "not yet" });
    expect(() => x.act({ type: "task.park", id: "t1", reason: "x" }, captain("t1"))).toThrow("refused");
  });
});

describe("put in the backlog by hand", () => {
  it("is parked while its goal runs by itself, so that it is not started again", () => {
    const x = planned();
    x.act({ type: "mode.set", mode: "automatic" });
    x.act({ type: "goal.include", id: "g1", go: true });
    x.act({ type: "task.start", id: "t1" }); x.run("t1");
    x.act({ type: "task.move", id: "t1", to: "backlog" });
    expect(x.get("t1")).toMatchObject({ stage: "backlog", parked: { reason: "it was put in the backlog by hand" } });
    x.act({ type: "task.start", id: "t1" });
    expect(x.get("t1").parked).toBeUndefined();
  });
  it("is not parked on Manual, nor when it is in no run", () => {
    const x = planned();
    x.act({ type: "goal.include", id: "g1", go: true });
    x.act({ type: "task.start", id: "t1" }); x.run("t1");
    x.act({ type: "task.move", id: "t1", to: "backlog" });
    expect(x.get("t1").parked).toBeUndefined();
    x.act({ type: "mode.set", mode: "automatic" });
    x.act({ type: "task.start", id: "t3" }); x.run("t3");
    x.act({ type: "task.move", id: "t3", to: "backlog" });
    expect(x.get("t3").parked).toBeUndefined();
  });
});

describe("a session closed by hand", () => {
  it("parks its card while the goal runs by itself, and only then", () => {
    const x = planned();
    x.act({ type: "task.start", id: "t1" }); x.run("t1"); x.act({ type: "task.close-session", id: "t1" });
    expect(x.get("t1").parked).toBeUndefined();
    x.act({ type: "mode.set", mode: "automatic" }); x.act({ type: "goal.include", id: "g2", go: true });
    x.act({ type: "task.start", id: "t3" }); x.run("t3"); x.act({ type: "task.close-session", id: "t3" });
    expect(x.get("t3").parked).toMatchObject({ reason: "its session was closed by hand" });
  });
});

describe("a card that is not sure", () => {
  it("loses the mark only on the operator's word", () => {
    const x = planned();
    x.act({ type: "task.edit", id: "t1", unsure: { why: "w", reading: "r" } }, CMD);
    expect(() => x.act({ type: "task.edit", id: "t1", unsure: null }, CMD)).toThrow(/operator's decision/);
    x.act({ type: "task.edit", id: "t1", unsure: null }, said("yes, that is what I meant"));
    expect(x.get("t1").unsure).toBeUndefined();
    x.act({ type: "task.edit", id: "t2", unsure: null }, CMD); // nothing there to take away
  });
  it("still knows after a drop and its undo what was left out before review", () => {
    const x = planned();
    x.act({ type: "task.start", id: "t1" }); x.run("t1");
    const t = x.get("t1"); t.preLeft = true; t.finished = { note: "n", at: 1, for: "operator" }; x.store.put(t);
    x.act({ type: "task.drop", id: "t1" }); expect(x.get("t1").preLeft).toBeUndefined();
    x.act({ type: "task.undo-drop", id: "t1" }); expect(x.get("t1").preLeft).toBe(true);
  });
});

describe("Automatic where Done runs nothing", () => {
  it("says that the work is merged nowhere", () => {
    const x = planned();
    expect(x.act({ type: "mode.set", mode: "automatic" }).message).not.toMatch(/merged nowhere/);
    x.act({ type: "mode.set", mode: "manual" }); x.w.workflow = { ...REVIEWED, steps: [] };
    expect(x.act({ type: "mode.set", mode: "automatic" }).message).toMatch(/merged nowhere: it stays on its branch/);
  });
});

describe("choices made for the operator", () => {
  it("stand on the card and in the history", () => {
    const x = planned();
    x.act({ type: "task.start", id: "t1" }); x.w.lights.t1 = "working";
    x.act({ type: "report.decided", id: "t1", choice: "Where the setting lives", picked: "In the config", why: "It is there already", undo: "Move one key" }, captain("t1"));
    expect(x.get("t1").decided).toEqual([{ at: x.w.now, choice: "Where the setting lives", picked: "In the config", why: "It is there already", undo: "Move one key" }]);
    expect(x.last()).toMatchObject({ kind: "report.decided", text: "Decided for the operator: Where the setting lives. Picked: In the config" });
    expect(() => x.act({ type: "report.decided", id: "t2", choice: "a", picked: "b", why: "c" }, captain("t1"))).toThrow("refused");
  });
});

describe("a crew's question that must wait", () => {
  it("is marked by how it starts", () => {
    const x = planned();
    x.act({ type: "task.start", id: "t3", as: "crew" }); 
    x.engine.internal.holder("alpha", "t3", { role: "crew", name: "t3", agent: "codex", crewTaskId: "crew-t3", startedBy: OP, startedAt: x.w.now });
    const ask = (question: string) => { const rec = crewRecord("crew-t3", "blocked"); x.w.crews["crew-t3"] = rec; x.engine.internal.crewEvent(rec, { type: "task.blocked", id: "crew-t3", reason: "explicit", question } as ControlEvent); return x.get("t3").question; };
    expect(ask("Blue or red?")).toMatchObject({ text: "Blue or red?" });
    expect(x.get("t3").question?.mustWait).toBeUndefined();
    expect(ask("MUST WAIT: drop the table?")).toMatchObject({ text: "drop the table?", mustWait: true });
  });
});
