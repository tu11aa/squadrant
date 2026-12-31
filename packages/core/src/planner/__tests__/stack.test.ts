// t94: what a card builds on while the pull requests before it wait for a merge. Rules on records; git and GitHub are in stack-git.test.ts.
import { describe, expect, it } from "vitest";
import type { PlannerActor, PlannerCheck, PlannerTask } from "@squadrant/shared";
import { liveCheckCard } from "../auto-run.js";
import { autoPlan } from "../automatic.js";
import { reportData, reportText } from "../report.js";
import { stackSays } from "../stack.js";
import { goalLine, phaseLines, taskText } from "../status-text.js";
import { captain, OP, REVIEWED, STACKED, world } from "./helpers.js";

const AUTO: PlannerActor = { role: "daemon", via: "automatic" };

/** Goal g1 with this plan, in a project that stacks. */
function planned(order: string, o: { workflow?: typeof STACKED | typeof REVIEWED; auto?: boolean } = {}) {
  const x = world();
  x.w.workflow = o.workflow ?? STACKED;
  const n = Math.max(...[...order.matchAll(/t(\d+)/g)].map((m) => Number(m[1])));
  for (let i = 1; i <= n; i++) x.act({ type: "task.create", title: `Card ${i}`, difficulty: "hard", why: "x" });
  x.act({ type: "goal.create", text: "Ship", horizon: "week" });
  const ordered = x.act({ type: "goal.order", id: "g1", order }).message;
  if (o.auto) { x.act({ type: "goal.include", id: "g1", go: true }); x.act({ type: "mode.set", mode: "automatic" }); }
  const patch = (id: string, f: (t: PlannerTask) => void) => { const t = x.get(id); f(t); x.store.put(t); };
  const up = (id: string) => { x.act({ type: "task.start", id }); x.run(id); };
  /** Finished with code on its own branch, its steps through, and with an open pull request. */
  const built = (id: string, sha = `sha-${id}`) => {
    const check: PlannerCheck = { at: x.w.now, code: true, cwd: `/w/${id}`, branch: `crew/${id}`, sha, base: "develop" };
    patch(id, (t) => { t.finished = { note: "built", at: x.w.now, for: "operator", check, reviewed: true }; t.stage = "progress"; t.pr = { url: `https://github.com/o/r/pull/${id.slice(1)}`, number: Number(id.slice(1)), state: "open", at: 1, draft: true }; });
    x.w.lights[id] = "idle";
  };
  const done = (id: string) => x.act({ type: "task.done", id, noWorkflow: true });
  const merged = (id: string) => x.engine.internal.prState("alpha", id, "merged");
  const goal = () => x.board().goals[0];
  const plan = () => autoPlan({ now: x.w.now, goals: x.store.goals("group:shop"), tasks: x.store.list("alpha"), view: (t) => { const c = x.card(t.id); return { light: c.light, column: c.column, ...(c.waiting ? { waiting: c.waiting } : {}) }; }, automatic: () => true, stacks: () => true });
  const steps = () => { const p = plan(); return [p.active?.id, ...p.steps.map((s) => `${s.do} ${s.task}`)]; };
  return { ...x, ordered, patch, up, built, done, merged, goal, steps };
}

describe("what a card starts from", () => {
  it("is the branch of the card before it while that is not merged", () => {
    const x = planned("t1 > t2");
    x.up("t1"); expect(x.get("t1").stack).toBeUndefined();
    x.built("t1");
    expect(x.goal().phases).toMatchObject([{ state: "through" }, { state: "ready" }]);
    x.up("t2");
    expect(x.get("t2").stack).toEqual({ on: "t1", branch: "crew/t1", into: "develop" });
  });
  it("is the base when the one before it is merged, had no code, or landed without a pull request", () => {
    for (const make of [(x: ReturnType<typeof planned>) => x.merged("t1"), (x: ReturnType<typeof planned>) => x.patch("t1", (t) => { t.finished!.check!.code = false; }), (x: ReturnType<typeof planned>) => x.engine.internal.landed("alpha", "t1")]) {
      const x = planned("t1 > t2"); x.up("t1"); x.built("t1"); make(x); x.up("t2");
      expect(x.get("t2").stack).toBeUndefined();
    }
  });
  it("is the base in a project without the step, whatever waits", () => {
    const x = planned("t1 t2 > t3", { workflow: REVIEWED });
    expect(x.ordered).not.toContain("side by side");
    x.up("t1"); x.up("t2"); x.built("t1"); x.built("t2");
    expect(x.goal().phases![1]).toMatchObject({ state: "ready" }); expect(x.goal().phases![1].held).toBeUndefined();
    x.up("t3");
    expect(x.get("t3").stack).toBeUndefined();
  });
  it("is the top of the line, also over a card that was sent back", () => {
    const x = planned("t1 > t2 > t3");
    x.up("t1"); x.built("t1"); x.up("t2"); x.built("t2");
    x.act({ type: "task.redo", id: "t1", comment: "a bug" });
    x.up("t3");
    expect(x.get("t3").stack).toMatchObject({ on: "t2" });
  });
  it("stays what it was when the card is put aside and started again", () => {
    const x = planned("t1 > t2");
    x.up("t1"); x.built("t1"); x.up("t2");
    x.act({ type: "task.move", id: "t2", to: "backlog" });
    x.act({ type: "task.start", id: "t2" });
    expect(x.get("t2").stack).toMatchObject({ on: "t1" });
    // The lower one, reopened, never stands on the one above it.
    x.done("t1"); x.act({ type: "task.reopen", id: "t1" }); x.act({ type: "task.start", id: "t1" });
    expect(x.get("t1").stack).toBeUndefined();
  });
});

describe("a card that went back to the backlog", () => {
  /** t1 is built and not merged, t2 stood on it, and the plan now has t3 first. */
  const replanned = (back: (x: ReturnType<typeof planned>) => void, order = "t1 > t3 > t2") => {
    const x = planned("t1 > t2 > t3"); x.up("t1"); x.built("t1"); back(x);
    return { ...x, says: x.act({ type: "goal.order", id: "g1", order }).message };
  };
  const pulled = (x: ReturnType<typeof planned>) => { x.up("t2"); x.act({ type: "task.move", id: "t2", to: "backlog" }); };
  it.each<[string, (x: ReturnType<typeof planned>) => void]>([
    ["pulled back", pulled],
    ["whose session never opened", (x) => { x.act({ type: "task.start", id: "t2" }); x.engine.internal.stepFailed("alpha", "t2", "start", "no room"); }],
    ["nobody could judge", (x) => { x.patch("t2", (t) => { delete t.difficulty; }); x.act({ type: "task.start", id: "t2" }); x.engine.internal.stepFailed("alpha", "t2", "judge", "no answer"); }],
  ])("%s holds nobody: another one starts from the branch below", (_n, back) => {
    for (const order of ["t1 > t3 > t2", "t1 > t3 t2"]) {
      const x = replanned(back, order);
      expect(JSON.stringify(x.goal().phases)).not.toContain("at work");
      x.up("t3"); expect(x.get("t3").stack).toMatchObject({ on: "t1", branch: "crew/t1" });
    }
  });
  it("starts in automatic mode too", () => {
    const x = planned("t1 > t2 > t3", { auto: true }); x.up("t1"); x.built("t1"); x.done("t1"); pulled(x);
    x.act({ type: "goal.order", id: "g1", order: "t1 > t3 > t2" });
    expect(x.steps()).toEqual(["g1", "start t3"]);
  });
  it("is one of the line again when a whole phase is started: the other one waits for it", () => {
    const x = replanned(pulled, "t1 > t2 t3"); x.w.lights.t2 = "closed";
    expect(x.act({ type: "goal.start", id: "g1" }).message).toContain('is being started: t2 "Card 2". Not yet: t3: t2 "Card 2" comes first in the same stack.');
  });
  it("goes on top of the one that took its place, and is told to take that in", () => {
    const x = replanned(pulled); x.up("t3");
    // Not beside it: the stack is one line.
    for (const type of ["task.start", "task.resume"] as const) { x.w.lights.t2 = "closed"; expect(() => x.act({ type, id: "t2" })).toThrow('t3 "Card 3" is at work on top of the same stack'); }
    x.built("t3"); x.act({ type: "task.start", id: "t2" });
    expect(x.get("t2").stack).toMatchObject({ on: "t3", branch: "crew/t3", into: "develop" });
    expect(x.get("t2").messages.map((m) => m.text).join()).toMatch(/builds on t3 "Card 3" now[^]*git merge sha-t3/);
  });
  // F11: the card below both may be merged by then.
  it.each<[string, (x: ReturnType<typeof planned>) => void]>([
    ["merged", (x) => x.merged("t1")],
    ["merged, and every card was told", (x) => { x.merged("t1"); for (const id of ["t2", "t3"]) x.engine.internal.stackMerged("alpha", id); }],
    ["merged as another commit", (x) => { x.merged("t1"); for (const id of ["t2", "t3"]) x.engine.internal.stackMerged("alpha", id, "abcdef1234567890"); }],
    ["merged as another commit, which the other one took in", (x) => { x.merged("t1"); for (const id of ["t2", "t3"]) x.engine.internal.stackMerged("alpha", id, "abcdef1234567890"); x.engine.internal.stackOver("alpha", "t3"); }],
  ])("goes on top of it also when the card below both is %s", (_n, merge) => {
    for (const type of ["task.start", "task.resume"] as const) {
      const x = replanned(pulled); x.up("t3"); x.built("t3"); merge(x); x.w.lights.t2 = "closed";
      x.act({ type, id: "t2" });
      expect(x.get("t2").stack).toEqual({ on: "t3", branch: "crew/t3", into: "develop" });
      expect(x.get("t2").messages.map((m) => m.text).join()).toMatch(/builds on t3 "Card 3" now[^]*git merge sha-t3/);
    }
  });
  it("waits for the one that took its place while that is at work, also when the card below both is merged", () => {
    for (const squash of [undefined, "abcdef1234567890"]) {
      const x = replanned(pulled); x.up("t3"); x.merged("t1");
      if (squash) for (const id of ["t2", "t3"]) x.engine.internal.stackMerged("alpha", id, squash);
      for (const type of ["task.start", "task.resume"] as const) { x.w.lights.t2 = "closed"; expect(() => x.act({ type, id: "t2" })).toThrow('t3 "Card 3" is at work on top of the same stack'); }
      expect(x.get("t2").stage).toBe("backlog");
    }
  });
  it("that was the first one goes on top of the one that comes before it now", () => {
    for (const open of [false, true]) {
      const x = planned("t1 > t2"); x.up("t1"); if (open) x.built("t1");
      x.act({ type: "task.move", id: "t1", to: "backlog" }); x.act({ type: "goal.order", id: "g1", order: "t2 > t1" });
      x.up("t2"); expect(x.get("t2").stack).toBeUndefined(); x.built("t2"); x.w.lights.t1 = "closed";
      x.act({ type: "task.start", id: "t1" });
      expect(x.get("t1").stack).toMatchObject({ on: "t2", branch: "crew/t2" });
      expect(x.get("t1").messages.map((m) => m.text).join()).toMatch(/builds on t2 "Card 2" now[^]*git merge sha-t2/);
    }
  });
  it("goes on where it stood when nothing came before it", () => {
    // The one below is merged, and nobody else was built.
    const x = replanned(pulled); x.merged("t1"); x.engine.internal.stackMerged("alpha", "t2", "abcdef1234567890"); x.act({ type: "task.start", id: "t2" });
    expect(x.get("t2").stack).toMatchObject({ on: "t1", squash: "abcdef1234567890" });
    // Another one builds on it: its place is its own.
    const y = planned("t1 > t2 > t3"); y.up("t1"); y.built("t1"); y.up("t2"); y.built("t2"); y.up("t3"); y.built("t3"); y.merged("t1"); y.engine.internal.stackMerged("alpha", "t2");
    y.act({ type: "task.move", id: "t2", to: "backlog" }); y.act({ type: "task.start", id: "t2" }); expect(y.get("t2").stack).toBeUndefined();
    // One beside the card it stands on did not take its place.
    const z = planned("t1 > t2 t3"); z.up("t1"); z.built("t1"); z.up("t2"); z.act({ type: "task.move", id: "t2", to: "backlog" });
    z.act({ type: "goal.order", id: "g1", order: "t1 t3 > t2" }); z.up("t3"); z.built("t3"); z.act({ type: "task.start", id: "t2" });
    expect(z.get("t2").stack).toMatchObject({ on: "t1" });
  });
  it("whose start failed is held as well when it is tried again after another one took its place", () => {
    const x = replanned((y) => { y.act({ type: "task.start", id: "t2" }); y.engine.internal.stepFailed("alpha", "t2", "start", "no room"); }); x.up("t3");
    expect(() => x.act({ type: "task.retry", id: "t2" })).toThrow('t3 "Card 3" is at work on top of the same stack');
    x.built("t3"); x.act({ type: "task.retry", id: "t2" }); expect(x.get("t2").stack).toMatchObject({ on: "t3" });
  });
  it("still holds the next one when its pull request stands in the stack, and says that", () => {
    const x = planned("t1 > t2 > t3"); x.up("t1"); x.built("t1"); x.up("t2"); x.built("t2");
    x.act({ type: "task.move", id: "t2", to: "backlog" }); x.act({ type: "goal.order", id: "g1", order: "t1 > t3 > t2" });
    expect(x.goal().phases![1].held).toBe('t3: t2 "Card 2" is in the backlog, and its pull request stands in the same stack. Start it first, or drop it.');
  });
  it("holds the next one while the only card below is at work again", () => {
    const x = planned("t1 > t2"); x.up("t1"); x.built("t1"); x.act({ type: "task.redo", id: "t1" });
    expect(() => x.act({ type: "task.start", id: "t2" })).toThrow('t1 "Card 1" is at work again. This card builds on it when it is finished');
  });
  it("in the middle of the line is stepped over: the next one stands on the top", () => {
    const x = planned("t1 > t2 > t3 > t4"); x.up("t1"); x.built("t1"); x.up("t2"); x.built("t2"); x.up("t3"); x.built("t3");
    x.act({ type: "task.move", id: "t2", to: "backlog" }); x.patch("t2", (t) => { delete t.pr; });
    x.up("t4"); expect(x.get("t4").stack).toMatchObject({ on: "t3" });
  });
});

describe("a stack is one line", () => {
  it("two cards of one phase run one after the other", () => {
    const x = planned("t1 > t2 t3 > t4");
    x.up("t1"); x.built("t1");
    // Only one of them is offered: the other one would have to stand on it.
    expect(x.goal().phases![1].cards.map((c) => c.startable)).toEqual([true, false]);
    const r = x.act({ type: "goal.start", id: "g1" }).message;
    expect(r).toContain('Phase 2 of "Ship" is being started: t2 "Card 2". Not yet: t3: t2 "Card 2" comes first in the same stack.');
    x.run("t2");
    expect(x.goal().phases![1]).toMatchObject({ state: "running", held: expect.stringContaining("t3: t2") });
    expect(() => x.act({ type: "task.start", id: "t3" })).toThrow('t3 "Card 3" cannot start yet. t2 "Card 2" is at work on top of the same stack. This card builds on it when it is finished');
    expect(() => x.act({ type: "goal.start", id: "g1" })).toThrow(/nothing to start: t3/);
    x.built("t2");
    expect(x.goal().phases![1]).toMatchObject({ state: "ready" });
    x.up("t3");
    expect(x.get("t3").stack).toMatchObject({ on: "t2" });
    x.built("t3"); x.up("t4");
    expect(x.get("t4").stack).toMatchObject({ on: "t3" });
  });
  it("cards of the first phase run side by side, and hold the next one until one of them is merged", () => {
    const x = planned("t1 t2 > t3");
    expect(x.ordered).toContain('t1 "Card 1" and t2 "Card 2" stand side by side in phase 1, so t3 "Card 3" cannot start before one of them is merged.');
    x.up("t1"); x.up("t2"); x.built("t1"); x.built("t2");
    const p = x.goal().phases![1];
    expect(p).toMatchObject({ state: "waits", held: 't3: It needs t1 "Card 1" and t2 "Card 2", which are not merged and stand side by side. It can start when one of them is merged.' });
    expect(phaseLines(x.goal(), "alpha")[1]).toContain("It can start when one of them is merged");
    expect(goalLine(x.goal(), "2026-12-23")).toContain("phase 2 of 2 waits");
    expect(() => x.act({ type: "task.start", id: "t3" })).toThrow("cannot start yet");
    expect(x.engine.internal.phasesReady("alpha")).toEqual([]);
    x.merged("t1");
    // The operator hears of it now, not when the phase before it was finished.
    expect(x.engine.internal.phasesReady("alpha")).toMatchObject([{ phase: { n: 2 } }]);
    x.up("t3");
    expect(x.get("t3").stack).toMatchObject({ on: "t2" });
  });
  it("tells once when a card that was held can start, also in a phase that runs already", () => {
    const ready = (x: ReturnType<typeof planned>) => x.engine.internal.phasesReady("alpha").map((r) => r.phase.cards.filter((c) => c.startable).map((c) => c.id).join());
    const x = planned("t1 > t2 t3"); x.up("t1"); x.built("t1"); expect(ready(x)).toEqual(["t2"]);
    x.up("t2"); expect(ready(x)).toEqual([]); x.built("t2"); expect(ready(x)).toEqual(["t3"]); expect(ready(x)).toEqual([]);
    // The plan was written while the phase was held.
    const y = planned("t1 t2"); for (const id of ["t1", "t2"]) { y.up(id); y.built(id); }
    y.act({ type: "task.create", title: "Card 3", difficulty: "hard", why: "x" }); y.act({ type: "goal.order", id: "g1", order: "t1 t2 > t3" });
    expect(ready(y)).toEqual([]); y.merged("t1"); expect(ready(y)).toEqual(["t3"]); expect(ready(y)).toEqual([]);
  });
  it("a pull request that was closed holds the next card", () => {
    const x = planned("t1 > t2"); x.up("t1"); x.built("t1");
    x.engine.internal.prState("alpha", "t1", "closed");
    expect(x.goal().phases![1].held).toContain('The pull request of t1 "Card 1" was closed and not merged');
  });
  it("says nothing about a plan in a line, nor when nothing comes after", () => {
    expect(planned("t1 > t2 > t3").ordered).not.toContain("side by side");
    expect(planned("t1 t2").ordered).not.toContain("side by side");
    expect(planned("t1 > t2 t3 > t4").ordered).not.toContain("side by side");
  });
});

describe("automatic mode", () => {
  it("starts the next phase on the branch of the one before, one card after the other", () => {
    const x = planned("t1 > t2 t3", { auto: true });
    expect(x.steps()).toEqual(["g1", "start t1"]);
    x.up("t1"); x.built("t1"); x.done("t1");
    expect(x.steps()).toEqual(["g1", "start t2"]);
    x.engine.apply("alpha", { type: "task.start", id: "t2" }, AUTO); x.run("t2");
    expect(x.steps()).toEqual(["g1"]);
    x.built("t2"); x.done("t2");
    expect(x.steps()).toEqual(["g1", "start t3"]);
  });
  it("goes on with the next goal when a card has no single branch to build on, and the report says why", () => {
    const x = planned("t1 t2 > t3", { auto: true });
    x.act({ type: "task.create", title: "Card 4", difficulty: "hard", why: "x" });
    x.act({ type: "goal.create", text: "Next", horizon: "week" });
    x.act({ type: "goal.order", id: "g2", order: "t4" }); x.act({ type: "goal.include", id: "g2", go: true });
    for (const id of ["t1", "t2"]) { x.up(id); x.built(id); x.done(id); }
    expect(x.steps()).toEqual(["g2", "start t4"]);
    const run = { scope: "group:shop", project: "alpha", startedAt: 1 };
    const data = reportData({ run, now: x.w.now, goals: x.store.goals("group:shop"), tasks: x.store.list("alpha"), events: x.store.events("alpha"), waiting: () => undefined, held: (t) => (t.id === "t3" ? "It needs both" : undefined) });
    expect(data.goals[0].rest).toMatchObject([{ id: "t3", says: "in the backlog, phase 2. It needs both" }]);
    expect(reportText(data)).toContain("It needs both");
    x.merged("t2");
    expect(x.steps()).toEqual(["g1", "start t3"]);
  });
  it("the live check of the whole goal starts from one branch and takes the others in itself", () => {
    const x = planned("t1 t2", { auto: true });
    for (const id of ["t1", "t2"]) { x.up(id); x.built(id); x.done(id); }
    x.engine.internal.checkGoalLive("alpha", "g1", liveCheckCard(x.store.goals("group:shop")[0], x.store.list("alpha"), "alpha", [], true));
    expect(x.steps()).toEqual(["g1", "start t3"]);
    x.act({ type: "task.start", id: "t3" });
    expect(x.get("t3").stack).toMatchObject({ on: "t1", also: ["t2"] });
    expect(x.engine.stackLines(x.get("t3"))[0]).toMatch(/starts from crew\/t1[^]*Merge these in locally: t2 "Card 2": branch crew\/t2\. Push nothing\./);
    expect(x.get("t3").text).toContain("or from the branch named above");
  });
});

describe("what a session is told", () => {
  it("names the branch, the pull request below and what not to do; its crews hear where they stand too", () => {
    const x = planned("t1 > t2"); x.up("t1"); x.built("t1"); x.up("t2");
    expect(x.engine.stackLines(x.get("t2"))).toEqual([expect.stringMatching(/starts from crew\/t1, the branch of t1 "Card 1" \(https:\/\/github\.com\/o\/r\/pull\/1\), which is not merged yet[^]*do not merge develop into your branch[^]*Never rebase/)]);
    const kid = x.engine.internal.crewStarting({ project: "alpha", parent: "t2", title: "Kid", text: "kid", by: captain("t2") });
    expect(stackSays(kid, x.store.list("alpha"))[0]).toContain("Your branch starts from crew/t1");
    expect(taskText(x.card("t2"), x.board(), [])).toContain('Builds on: t1 "Card 1", PR https://github.com/o/r/pull/1 (open). It goes into develop after that one');
    expect(x.engine.stackLines(x.get("t1"))).toEqual([]);
  });
  it("that it stands on the base, when the one below is merged while it works", () => {
    const x = planned("t1 > t2"); x.up("t1"); x.built("t1"); x.up("t2"); x.merged("t1");
    x.engine.internal.stackMerged("alpha", "t2");
    expect(x.get("t2").stack).toBeUndefined();
    expect(x.get("t2").messages.at(-1)!.text).toContain('t1 "Card 1" is merged, so your branch stands on develop now');
  });
  it("the drop of a card names those that build on it", () => {
    const x = planned("t1 > t2"); x.up("t1"); x.built("t1"); x.up("t2");
    expect(x.act({ type: "task.drop", id: "t1" }).message).toContain('t2 "Card 2" builds on its branch and keeps that work');
  });
});

describe("a change below a card that is done", () => {
  const twoDone = () => { const x = planned("t1 > t2"); for (const id of ["t1", "t2"]) { x.up(id); x.built(id); x.done(id); x.engine.internal.sessionEnded("alpha", id, "Closed"); x.w.lights[id] = "closed"; } return x; };
  it("brings it back to work; the done stands and the steps of Done do not run again", () => {
    const x = twoDone();
    expect(x.engine.internal.takesIn("alpha", "t2", "t1, which it builds on, has changed", "Merge it.")).toBe(true);
    expect(x.get("t2")).toMatchObject({ stage: "progress", doneWord: { ran: true, by: OP }, fixing: { below: true, n: 0 } });
    const says = x.get("t2").messages.at(-1)!.text;
    expect(says).toMatch(/t2 was done, and t1, which it builds on, has changed\.[^]*the steps of Done do not run a second time/);
    expect(says).not.toContain("failure");
    // Asked again while it works on it, nothing more happens.
    expect(x.engine.internal.takesIn("alpha", "t2", "x", "y")).toBe(false);
    x.w.lights.t2 = "working";
    x.engine.internal.checked("alpha", "t2", { at: 1, code: true, cwd: "/w", branch: "crew/t2", sha: "new", base: "develop" });
    x.act({ type: "report.finished", id: "t2", note: "took it in" }, captain("t2"));
    expect(x.get("t2").finishing).toMatchObject({ phase: "pre" });
    x.engine.internal.workflowDone("alpha", "t2", x.get("t2").finishing!.at);
    expect(x.get("t2")).toMatchObject({ stage: "done", finished: { check: { sha: "new" } } });
    expect(x.get("t2").finishing).toBeUndefined(); expect(x.get("t2").fixing).toBeUndefined();
  });
  it("a done said again while its steps run does not run the steps of Done a second time", () => {
    const x = twoDone(); x.engine.internal.takesIn("alpha", "t2", "x", "y"); x.w.lights.t2 = "working";
    expect(taskText(x.card("t2"), x.board(), [])).toContain("said done: it is done again when the steps before review are through. The steps of Done do not run a second time.");
    x.engine.internal.checked("alpha", "t2", { at: 1, code: true, cwd: "/w", branch: "crew/t2", sha: "new", base: "develop" });
    x.act({ type: "report.finished", id: "t2", note: "took it in" }, captain("t2")); x.act({ type: "task.done", id: "t2" });
    expect(x.get("t2").doneWord).toMatchObject({ ran: true });
    x.engine.internal.workflowDone("alpha", "t2", x.get("t2").finishing!.at);
    expect(x.get("t2").stage).toBe("done"); expect(x.get("t2").finishing).toBeUndefined();
  });
  it("waits while its session is being closed", () => {
    const x = twoDone(); x.patch("t2", (t) => { t.closing = { at: 1 }; });
    expect(x.engine.internal.takesIn("alpha", "t2", "x", "y")).toBe(false);
    expect(x.get("t2").stage).toBe("done");
  });
});

describe("a follow-up of a card whose pull request is open", () => {
  function left(state: "done" | "waits" = "done") {
    const x = planned("t1 > t2"); x.up("t1"); x.built("t1"); x.up("t2"); x.built("t2");
    if (state === "done") { x.done("t1"); x.engine.internal.sessionEnded("alpha", "t1", "Closed"); x.w.lights.t1 = "closed"; }
    const f = x.act({ type: "task.create", title: "Too slow", text: "The list takes 3 s" }).task!.id;
    x.patch(f, (t) => { t.followUp = { of: "t1", goal: "g1" }; });
    return { ...x, f };
  }
  it("goes onto that pull request: the card is at work again with it, and no new card starts", () => {
    const x = left(), r = x.act({ type: "task.link", id: x.f, goal: "g1" });
    expect(r.message).toMatch(/t3 goes onto the pull request it belongs to: it is merged into t1 "Card 1", which is at work again\. t2 above it takes the fix in after that/);
    expect(r.effects).toContainEqual({ kind: "resume", project: "alpha", task: "t1" });
    expect(x.get("t1")).toMatchObject({ stage: "progress", text: expect.stringContaining("The list takes 3 s") });
    expect(x.get("t1").doneWord).toBeUndefined(); expect(x.get("t1").finished).toBeUndefined();
    expect(x.get("t1").messages.at(-1)!.text).toMatch(/moved the follow-up t3 "Too slow" into the goal[^]*The list takes 3 s[^]*same branch/);
    expect(x.get(x.f)).toMatchObject({ stage: "dropped", mergedInto: "t1" });
    expect(x.goal().phases).toHaveLength(2);
  });
  it("the same for one that waits for the operator, whose open session hears it once", () => {
    const x = left("waits"), was = x.get("t1").messages.length, r = x.act({ type: "task.link", id: x.f, goal: "g1" });
    expect(r.effects).toEqual([]);
    expect(x.get("t1").messages.length).toBe(was + 1);
    expect(x.get("t1").stage).toBe("progress");
  });
  it("waits while the steps of that card run", () => {
    const x = left("waits"); x.patch("t1", (t) => { t.finishing = { at: 1, by: OP, phase: "pre", steps: [{ name: "Push", run: "x", timeoutMs: 1, state: "running" }] }; });
    expect(() => x.act({ type: "task.link", id: x.f, goal: "g1" })).toThrow(/steps before review of t1 run/);
    expect(x.get(x.f).stage).toBe("backlog");
  });
  it("that cannot be merged changes nothing: not its card, not the goal", () => {
    const kid = left(); kid.engine.internal.crewStarting({ project: "alpha", parent: kid.f, title: "Kid", text: "kid", by: OP });
    const setup = left("waits"); setup.patch("t1", (t) => { t.setup = { by: OP, steps: [{ key: "start", who: "daemon", state: "running" }] }; });
    for (const [x, why] of [[kid, "has open child tasks"], [setup, "t1 is being started"]] as const) {
      const was = [x.get("t1"), x.store.goals("group:shop"), x.get(x.f)];
      expect(() => x.act({ type: "task.link", id: x.f, goal: "g1" })).toThrow(why);
      expect([x.get("t1"), x.store.goals("group:shop"), x.get(x.f)]).toEqual(was);
    }
  });
  it("leaves a plan that waits for the operator where it is", () => {
    const x = left("waits"); x.patch("t1", (t) => { t.stage = "planning"; delete t.finished; t.plan = { note: "a plan", at: 1 }; });
    expect(x.act({ type: "task.link", id: x.f, goal: "g1" }).message).toContain("which is in Planning");
    expect(x.get("t1")).toMatchObject({ stage: "planning", plan: { note: "a plan" }, text: expect.stringContaining("The list takes 3 s") });
  });
  it("is a new phase when that one is merged, was found by the live check, or the project does not stack", () => {
    const m = left(); m.merged("t1");
    expect(m.act({ type: "task.link", id: m.f, goal: "g1" }).message).toContain("in phase 3");
    const l = left(); l.patch("t1", (t) => { t.checksGoal = true; });
    expect(l.act({ type: "task.link", id: l.f, goal: "g1" }).message).toContain("in phase 3");
    const w = left(); w.w.workflow = REVIEWED;
    expect(w.act({ type: "task.link", id: w.f, goal: "g1" }).message).toContain("in phase 3");
  });
});
