// t35 part 3: what a card says it needs, the planner's proposal, and the operator's yes. The run itself is in goal-run.test.ts.
import { describe, expect, it } from "vitest";
import { parseAction } from "../action.js";
import { taskBrief } from "../brief.js";
import { captain, CMD, OP, REVIEWED, world } from "./helpers.js";

const said = (word: string) => ({ ...CMD, word });
const UNSURE = { why: "no limit was named", reading: "at most 10 rows" };

/** Three cards and a goal in the run without its go. */
function planned() {
  const x = world();
  x.w.workflow = REVIEWED;
  for (const title of ["One", "Two", "Three"]) x.act({ type: "task.create", title, difficulty: "hard", why: "x" });
  x.act({ type: "goal.create", text: "First", horizon: "week" });
  x.act({ type: "goal.include", id: "g1" });
  const goal = () => x.store.goals("group:shop").find((g) => g.id === "g1")!;
  const propose = (order = "t1 t2 > t3", safer = "t1 > t2 > t3") => x.act({ type: "goal.propose", id: "g1", order, safer }, CMD);
  const kinds = () => x.store.events("alpha").map((e) => e.kind);
  return { ...x, goal, propose, kinds };
}

describe("done when, and what the planner is not sure of", () => {
  it("is set at create and edit, removed with null, and reaches the brief", () => {
    const x = world();
    x.act({ type: "task.create", title: "A list", doneWhen: "It shows at most 10 rows", unsure: UNSURE, ticket: null }, CMD);
    expect(x.get("t1")).toMatchObject({ doneWhen: "It shows at most 10 rows", unsure: UNSURE });
    expect(taskBrief(x.get("t1"))).toMatch(/Done when: It shows at most 10 rows[^]*not sure[^]*no limit was named[^]*at most 10 rows/);
    x.act({ type: "task.edit", id: "t1", doneWhen: null, unsure: null });
    expect(x.get("t1").doneWhen).toBeUndefined();
    expect(x.get("t1").unsure).toBeUndefined();
    expect(taskBrief(x.get("t1"))).not.toMatch(/Done when|not sure/);
  });
  it("tells a session at work when it changes", () => {
    const x = planned();
    x.act({ type: "task.start", id: "t1" }); x.run("t1");
    x.act({ type: "task.edit", id: "t1", doneWhen: "Two buttons" });
    expect(x.get("t1").messages.at(-1)!.text).toContain("Two buttons");
    x.act({ type: "task.edit", id: "t1", unsure: UNSURE });
    expect(x.get("t1").messages.at(-1)!.text).toContain("at most 10 rows");
  });
  it("is not a session's to set, and has its shape checked", () => {
    const x = planned();
    x.act({ type: "task.start", id: "t1" }); x.run("t1");
    expect(() => x.act({ type: "task.edit", id: "t1", doneWhen: "anything" }, captain("t1"))).toThrow("refused");
    expect(() => x.act({ type: "task.create", title: "n", parent: "t1", unsure: UNSURE }, captain("t1"))).toThrow("refused");
    expect(() => parseAction({ type: "task.edit", id: "t1", unsure: { why: "x" } })).toThrow(/unsure/);
    expect(parseAction({ type: "task.edit", id: "t1", doneWhen: null, unsure: null })).toMatchObject({ doneWhen: null, unsure: null });
  });
});

describe("goal.propose", () => {
  it("writes the plan and keeps the safer one, with no word of the operator", () => {
    const x = planned();
    const r = x.propose();
    expect(x.get("t3").step).toBe("2");
    expect(x.goal().run!.safer).toEqual({ order: "t1 > t2 > t3", at: x.w.now });
    expect(x.goal().run!.goAt).toBeUndefined();
    expect(x.kinds()).toContain("goal.proposed");
    const notice = r.effects.find((e) => e.kind === "notice") as { text: string };
    expect(notice.text).toMatch(/phase 1: t1 "One", t2 "Two"[^]*phase 2: t3 "Three"/);
    expect(notice.text).toMatch(/squadrant goal go g1/);
  });
  it("names the unsure cards and why in the notice", () => {
    const x = planned();
    x.act({ type: "task.edit", id: "t2", unsure: UNSURE });
    const notice = x.propose().effects.find((e) => e.kind === "notice") as { text: string };
    expect(notice.text).toMatch(/t2 "Two"[^\n]*no limit was named/);
  });
  it("is refused outside the run, for a session, and checks both orders before anything changes", () => {
    const x = planned();
    x.act({ type: "goal.create", text: "Loose", horizon: "week" });
    expect(() => x.act({ type: "goal.propose", id: "g2", order: "t1", safer: "t1" }, CMD)).toThrow(/not in the run/);
    x.act({ type: "task.start", id: "t1" }); x.run("t1");
    expect(() => x.act({ type: "goal.propose", id: "g1", order: "t1", safer: "t1" }, captain("t1"))).toThrow("refused");
    expect(() => x.propose("t1 t2", "t1 > t9")).toThrow(/no task 't9'/);
    expect(() => x.propose("t1 t2", "t1")).toThrow(/same cards/);
    expect(() => x.propose("t1 t2", "none")).toThrow(/same cards|empty/);
    expect(x.get("t2").goal).toBeUndefined();
    expect(x.get("t2").step).toBeUndefined();
  });
  it("is refused for a goal that may go already", () => {
    const x = planned();
    x.propose();
    x.act({ type: "goal.go", id: "g1" });
    expect(() => x.propose()).toThrow(/may go already/);
  });
  it("is cleared of its unsure marks by the go", () => {
    const x = planned();
    x.act({ type: "task.edit", id: "t2", unsure: UNSURE });
    x.propose();
    x.act({ type: "goal.go", id: "g1" }, said("go"));
    expect(x.get("t2").unsure).toBeUndefined();
  });
  it("is cleared of them by an include with go too", () => {
    const x = planned();
    x.act({ type: "task.edit", id: "t2", unsure: UNSURE });
    x.propose();
    x.act({ type: "goal.include", id: "g1", go: true }, OP);
    expect(x.get("t2").unsure).toBeUndefined();
  });
});
