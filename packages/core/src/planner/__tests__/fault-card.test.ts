// Patrol's own cards: what it may accept and end by itself, and that nothing else can be ended this way.
import { describe, expect, it } from "vitest";
import type { PlannerAction, PlannerActor, PlannerCheck, PlannerTask } from "@squadrant/shared";
import type { RoundSaid } from "../rounds.js";
import { captain, CMD, OP, REVIEWED, world } from "./helpers.js";

const PATROL: PlannerActor = { role: "daemon", via: "patrol" };
const FAULT = "f-1a2b3c4d5e";

function healer() {
  const x = world();
  x.w.workflow = REVIEWED;
  const { effects, task } = x.engine.internal.heal("alpha", { fault: FAULT, title: `Fault ${FAULT}: hooks`, text: "the words of the fault", doneWhen: "it is healed" });
  x.run(task.id);
  const id = task.id;
  const patrol = (a: PlannerAction) => x.act(a, PATROL);
  const cause = (is: Parameters<typeof x.engine.internal.causeKnown>[2] = "found") => x.engine.internal.causeKnown("alpha", id, is, "words");
  const plan = (o: object = { safe: "one line and a test" }) => x.act({ type: "report.plan-ready", id, note: "the plan", ...o }, captain(id));
  /** Reported finished, with what the gate and the reviewer found. */
  const finished = (o: { check?: Partial<PlannerCheck>; safe?: boolean; unsafe?: string; sha?: string; review?: Partial<RoundSaid> } = {}) => {
    const check = { at: x.w.now, code: true, cwd: "/w", branch: "crew/x", sha: "aaaa1111", base: "develop", evidence: "green" as const, dangers: [], ...o.check };
    x.engine.apply("alpha", { type: "report.finished", id, note: "fixed" }, captain(id), check);
    const run = x.get(id).finishing;
    if (!run) return;
    x.engine.internal.workflowStep("alpha", id, run.at, "Review", "running");
    const end = x.engine.internal.reviewed("alpha", id, run.at, "Review", o.sha ?? "aaaa1111", { by: "x", card: "c", earlier: [], found: [], notes: "", ...o.review, ...(o.safe === undefined ? {} : { safe: o.safe }), ...(o.unsafe ? { unsafe: o.unsafe } : {}) });
    if (end !== "ok") return;
    x.engine.internal.workflowStep("alpha", id, run.at, "Review", "ok");
    x.engine.internal.workflowDone("alpha", id, run.at);
  };
  const built = () => { cause(); plan(); patrol({ type: "task.accept-plan", id }); };
  return { ...x, id, effects, patrol, cause, plan, finished, built, t: () => x.get(id) as PlannerTask };
}

describe("a card for a fault", () => {
  it("is made and started in one go, as a captain, by Patrol", () => {
    const h = healer();
    expect(h.effects).toEqual([{ kind: "start", project: "alpha", task: h.id }]);
    expect(h.t()).toMatchObject({ stage: "planning", createdBy: PATROL, fault: { id: FAULT, attempt: 1 }, doneWhen: "it is healed", difficulty: "hard" });
  });
  it("takes no plan and no finished report before a cause was reported", () => {
    const h = healer();
    expect(() => h.plan()).toThrow(/report the cause first/);
    expect(() => h.act({ type: "report.finished", id: h.id, note: "x" }, captain(h.id))).toThrow(/report the cause first/);
  });
  it("takes a plan only with one verdict, and another card takes none", () => {
    const h = healer();
    h.cause();
    expect(() => h.plan({})).toThrow(/'safe' or 'danger'/);
    expect(() => h.plan({ safe: "a", danger: "b" })).toThrow(/'safe' or 'danger'/);
    h.act({ type: "task.create", title: "other", difficulty: "hard", why: "x", start: true });
    h.run("t2");
    expect(() => h.act({ type: "report.plan-ready", id: "t2", note: "n", safe: "x" }, captain("t2"))).toThrow(/only for a card that Patrol made/);
  });
  it("is not built before its plan was accepted", () => {
    const h = healer();
    h.cause(); h.plan();
    expect(() => h.finished()).toThrow(/plan.*accepted/);
  });
});

describe("what Patrol accepts", () => {
  it("a safe plan of its own card, and it is recorded as Patrol's", () => {
    const h = healer();
    h.cause(); h.plan();
    h.patrol({ type: "task.accept-plan", id: h.id });
    expect(h.t()).toMatchObject({ stage: "progress", plan: { acceptedBy: "patrol" } });
    expect(h.store.events("alpha", { task: h.id }).at(-1)).toMatchObject({ kind: "plan.accepted", by: PATROL });
    expect(h.t().messages.at(-1)!.text).toMatch(/^Patrol accepted the plan/);
  });
  it("no dangerous one, none without a cause, and none that the operator took over", () => {
    let h = healer();
    h.cause(); h.plan({ danger: "rule 2: it changes who may approve" });
    expect(() => h.patrol({ type: "task.accept-plan", id: h.id })).toThrow(/dangerous, rule 2/);
    expect(h.card(h.id).waiting).toMatchObject({ kind: "plan", text: expect.stringContaining("dangerous, rule 2: it changes who may approve") });
    h = healer();
    h.cause("not-found");
    h.act({ type: "task.move", id: h.id, to: "progress" });
    h.plan();
    expect(() => h.patrol({ type: "task.accept-plan", id: h.id })).toThrow(/yours to end|not known/);
    h = healer();
    h.cause(); h.plan();
    h.act({ type: "task.revise-plan", id: h.id, comment: "smaller" });
    h.plan();
    expect(() => h.patrol({ type: "task.accept-plan", id: h.id })).toThrow(/yours to end/);
  });
  it("not one whose healer said before that the operator is needed: it cannot take that back", () => {
    let h = healer();
    h.cause(); h.plan({ danger: "rule 2: the gate" }); h.plan({ safe: "I was wrong" });
    expect(() => h.patrol({ type: "task.accept-plan", id: h.id })).toThrow(/its healer said before: dangerous, rule 2/);
    expect(h.card(h.id).waiting!.text).toContain("its healer said before");
    h = healer();
    h.cause("not-found"); h.cause("found"); h.plan();
    expect(() => h.patrol({ type: "task.accept-plan", id: h.id })).toThrow(/its healer said before: cause not found/);
  });
  it("never one of another card", () => {
    const h = healer();
    h.act({ type: "task.create", title: "other", difficulty: "hard", why: "x", start: true });
    h.run("t2");
    h.act({ type: "report.plan-ready", id: "t2", note: "n" }, captain("t2"));
    expect(() => h.patrol({ type: "task.accept-plan", id: "t2" })).toThrow(/only for cards it made/);
  });
});

describe("when Patrol says done", () => {
  it("after a safe plan, a clean look at the files and a reviewer who says safe: its Done runs", () => {
    const h = healer();
    h.built(); h.finished({ safe: true });
    h.patrol({ type: "task.done", id: h.id });
    expect(h.t().finishing).toMatchObject({ by: PATROL, steps: [{ name: "Merge" }] });
    h.engine.internal.workflowDone("alpha", h.id, h.t().finishing!.at);
    expect(h.t().stage).toBe("done");
    // No event says that the operator did it.
    expect(h.store.events("alpha", { task: h.id }).filter((e) => e.by.role === "operator")).toEqual([]);
  });
  it.each([
    ["a file of the dangerous list", { safe: true, check: { dangers: ["rule 2 (x): gate.ts"] } }, /dangerous, rule 2/],
    ["files that were not looked at", { safe: true, check: { dangers: undefined } }, /not held against/],
    ["a reviewer who says no", { safe: false, unsafe: "it changes a default" }, /it changes a default/],
    ["a reviewer who did not say", {}, /did not say/],
    ["a review of another commit", { safe: true, sha: "bbbb2222" }, /another commit/],
    ["no verify", { safe: true, check: { evidence: "none" as const } }, /verify/],
    ["no code at all", { safe: true, check: { code: false } }, /nothing was changed/],
  ])("not with %s: the card waits and says why", (_what, o, why) => {
    const h = healer();
    h.built(); h.finished(o as never);
    expect(() => h.patrol({ type: "task.done", id: h.id })).toThrow(why);
    expect(h.card(h.id)).toMatchObject({ column: "waiting", waiting: { kind: "finished", text: expect.stringMatching(why) } });
    // The operator's own done works as on any card.
    h.act({ type: "task.done", id: h.id });
    expect(h.t().finishing?.by.role ?? h.t().stage).toMatch(/operator|done/);
  });
  it("not with a bug that its reviews left as a follow-up (t86)", () => {
    const h = healer();
    const bug = { level: "bug" as const, where: "a.ts:1", what: "slow" };
    h.built(); h.finished({ safe: true, review: { found: [bug] } });
    expect(h.t()).toMatchObject({ stage: "progress", fixing: { review: true } });
    h.finished({ safe: true, review: { found: [{ ...bug, caseOf: "F1" }], earlier: [{ id: "F1", state: "fixed" }] } });
    expect(() => h.patrol({ type: "task.done", id: h.id })).toThrow(/its reviews left a bug open: t2/);
    expect(h.card(h.id).waiting).toMatchObject({ kind: "finished", text: expect.stringContaining("Waits for you: its reviews left a bug open") });
    h.act({ type: "task.done", id: h.id });
  });
  it("not without a review step or a Done that merges", () => {
    const h = healer();
    h.w.workflow = { steps: REVIEWED.steps };
    h.built(); h.finished({ safe: true });
    expect(() => h.patrol({ type: "task.done", id: h.id })).toThrow(/no fresh agent/);
    const g = healer();
    g.w.workflow = { ...REVIEWED, steps: [] };
    g.built(); g.finished({ safe: true });
    expect(() => g.patrol({ type: "task.done", id: g.id })).toThrow(/merges nothing/);
  });
  it("not when the operator accepted the plan, or gave the healer something", () => {
    let h = healer();
    h.cause(); h.plan({ danger: "rule 2" });
    h.act({ type: "task.accept-plan", id: h.id });
    h.finished({ safe: true });
    expect(() => h.patrol({ type: "task.done", id: h.id })).toThrow(/yours to end/);
    h = healer();
    h.built(); h.finished({ safe: true });
    h.engine.internal.operatorTyped("alpha", h.id, "also change the default", h.w.now + 1);
    expect(() => h.patrol({ type: "task.done", id: h.id })).toThrow(/yours to end/);
  });
  it("not when the operator typed to the healer while it built; an answer to its question is only an answer", () => {
    let h = healer();
    h.built();
    h.engine.internal.operatorTyped("alpha", h.id, "do not merge it, I want to look", h.w.now + 1);
    h.finished({ safe: true });
    expect(() => h.patrol({ type: "task.done", id: h.id })).toThrow(/yours to end/);
    h = healer();
    h.built();
    h.act({ type: "report.ask", id: h.id, question: "A or B?" }, captain(h.id));
    h.engine.internal.operatorTyped("alpha", h.id, "A", h.w.now + 1);
    h.finished({ safe: true });
    h.patrol({ type: "task.done", id: h.id });
  });
  it("never for another card, on Automatic either", () => {
    const h = healer();
    h.act({ type: "task.create", title: "other", difficulty: "hard", why: "x", start: true });
    h.run("t2");
    h.act({ type: "report.finished", id: "t2", note: "x" }, captain("t2"));
    expect(() => h.patrol({ type: "task.done", id: "t2" })).toThrow(/only for cards it made/);
    expect(() => h.patrol({ type: "task.redo", id: "t2" })).toThrow(/only for cards it made/);
    expect(() => h.patrol({ type: "task.drop", id: "t2" })).toThrow(/only for cards it made/);
  });
  it("a merge that failed is looked at again from the start: the done does not stand", () => {
    const h = healer();
    h.built(); h.finished({ safe: true });
    h.patrol({ type: "task.done", id: h.id });
    const run = h.t().finishing!;
    h.engine.internal.workflowStep("alpha", h.id, run.at, "Merge", "running");
    h.engine.internal.workflowFailed("alpha", h.id, run.at, "Merge", "conflict");
    expect(h.t()).toMatchObject({ stage: "progress", fixing: { n: 1 } });
    expect(h.t().doneWord).toBeUndefined();
    expect(h.t().messages.at(-1)!.text).toMatch(/^Patrol marked .* done/);
    h.finished({ safe: false, unsafe: "now it is not" });
    expect(h.t()).toMatchObject({ stage: "progress", finished: { reviewed: true } });
    expect(h.t().finishing).toBeUndefined();
  });
});

describe("when it does not go on", () => {
  it("a cause that was not found parks the card with the reason, and the operator can take it up", () => {
    const h = healer();
    h.cause("not-found");
    expect(h.card(h.id)).toMatchObject({ column: "waiting", waiting: { kind: "parked", text: "Cause not found: words" } });
    h.engine.internal.operatorTyped("alpha", h.id, "add the logging then", h.w.now + 1);
    expect(h.t().parked).toBeUndefined();
    expect(h.t().fault!.yours).toBeTypeOf("number");
  });
  it("the first attempt is sent back by Patrol without a word to the operator, and counted", () => {
    const h = healer();
    h.built();
    h.act({ type: "report.gave-up", id: h.id, reason: "it cannot be done this way" }, captain(h.id));
    h.engine.internal.secondAttempt("alpha", h.id, "it cannot be done this way");
    expect(h.t()).toMatchObject({ stage: "progress", fault: { attempt: 2 } });
    expect(h.t().gaveUp).toBeUndefined();
    expect(h.t().messages.at(-1)!.text).toMatch(/second and last attempt[\s\S]*another way/);
  });
  it("a blocker that stopped the first attempt is whole in the message of the second (t86)", () => {
    const h = healer(), what = `loses rows ${"x".repeat(1000)} END`;
    h.built(); h.finished({ review: { found: [{ level: "blocker", where: "a.ts:1", what }] } });
    for (let i = 0; i < 3; i++) h.finished({ review: { earlier: [{ id: "F1", state: "open", says: "still" }] } });
    expect(h.t().finishing!.steps[0]).toMatchObject({ state: "failed", blockers: ["F1"] });
    h.engine.internal.secondAttempt("alpha", h.id, "short");
    expect(h.t().messages.at(-1)!.text).toContain(what);
    expect(h.t().rounds).toMatchObject({ loop: 0, findings: [{ state: "open", tries: 0 }] });
  });
  it("a step that failed for the fourth time is not explained to the operator while Patrol sends it back", () => {
    const h = healer();
    h.built();
    const fail = () => { const r = h.t().finishing!; h.engine.internal.workflowFailed("alpha", h.id, r.at, r.steps[0].name, "red"); };
    const again = () => h.engine.apply("alpha", { type: "report.finished", id: h.id, note: "fixed" }, captain(h.id), { at: h.w.now, code: true, cwd: "/w", sha: "a", evidence: "green", dangers: [] });
    for (let i = 0; i < 4; i++) { again(); fail(); }
    expect(h.t().finishing!.steps[0].state).toBe("failed");
    expect(h.t().messages.at(-1)!.text).not.toMatch(/Explain to the operator/);
    h.engine.internal.secondAttempt("alpha", h.id, "red");
    expect(h.t()).toMatchObject({ fault: { attempt: 2 }, stage: "progress" });
    for (let i = 0; i < 4; i++) { again(); fail(); }
    expect(h.t().messages.at(-1)!.text).toMatch(/Explain to the operator/);
    expect(h.card(h.id).waiting?.kind).toBe("workflow");
  });
  it("the fault is back after the merge: the card is open again and waits, with no healer at work", () => {
    const h = healer();
    h.built(); h.finished({ safe: true });
    h.patrol({ type: "task.done", id: h.id });
    h.engine.internal.workflowDone("alpha", h.id, h.t().finishing!.at);
    h.w.lights[h.id] = "closed";
    h.engine.internal.faultBack("alpha", h.id, "seen 2 times since");
    expect(h.card(h.id)).toMatchObject({ column: "waiting", waiting: { kind: "parked", text: expect.stringContaining("The fault is back") } });
    expect(h.t().fault!.yours).toBeTypeOf("number");
  });
  it("automatic mode leaves it alone, also inside a goal of the run", () => {
    const h = healer();
    h.act({ type: "goal.create", text: "g", horizon: "week" });
    h.act({ type: "task.link", id: h.id, goal: "g1" });
    h.act({ type: "goal.order", id: "g1", order: h.id });
    h.act({ type: "goal.include", id: "g1", go: true });
    h.act({ type: "mode.set", mode: "automatic" });
    h.cause(); h.plan({ danger: "rule 1" });
    expect(() => h.act({ type: "task.accept-plan", id: h.id }, { role: "daemon", via: "automatic" })).toThrow(/Patrol made/);
  });
  it("a commander passes on the operator's word as on any card", () => {
    const h = healer();
    h.cause(); h.plan({ danger: "rule 2" });
    expect(() => h.act({ type: "task.accept-plan", id: h.id }, CMD)).toThrow(/own words/);
    h.act({ type: "task.accept-plan", id: h.id }, { ...CMD, word: "yes" });
    expect(h.t().fault!.yours).toBeTypeOf("number");
    expect(h.t().plan!.acceptedBy).toBeUndefined();
    expect(OP.role).toBe("operator");
  });
});
