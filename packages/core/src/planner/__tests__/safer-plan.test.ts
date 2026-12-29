// t35 part 3, the rules of the safer run by themselves.
import { describe, expect, it } from "vitest";
import type { PlannerGoal, PlannerTask } from "@squadrant/shared";
import { autoPlan } from "../automatic.js";

const task = (id: string, step: string, o: Partial<PlannerTask> = {}) => ({ id, project: "alpha", title: id, stage: "backlog", goal: "g1", step, messages: [], ...o }) as unknown as PlannerTask;
const UNSURE = { why: "w", reading: "r" };
const FINISHED = { note: "n", at: 1, for: "operator" as const };
function plan(tasks: PlannerTask[], safer = true, waiting: Record<string, "finished" | "question"> = {}) {
  const goal = { id: "g1", state: "open", run: { at: 1, place: 0, goAt: 1, ...(safer ? { saferSince: 1 } : {}), by: { role: "operator", via: "cli" } } } as unknown as PlannerGoal;
  return autoPlan({ now: 1, goals: [goal], tasks, automatic: () => true, view: (t) => ({ light: "idle", column: "progress", ...(waiting[t.id] ? { waiting: { kind: waiting[t.id], text: "x", since: 1 } } : {}) }) });
}
const starts = (p: ReturnType<typeof plan>) => p.steps.filter((s) => s.do === "start").map((s) => s.task);

describe("the safer run", () => {
  it("starts one card, a sure one first, and all of them once the operator said go", () => {
    const cards = () => [task("t1", "1", { unsure: UNSURE }), task("t2", "1"), task("t3", "1")];
    expect(starts(plan(cards()))).toEqual(["t2"]);
    expect(starts(plan(cards(), false))).toEqual(["t1", "t2", "t3"]);
  });
  it("lets an unsure card's later phase start when it is finished, but not a sure one's", () => {
    const first = () => task("t1", "1", { unsure: UNSURE, stage: "progress", finished: FINISHED });
    expect(starts(plan([first(), task("t2", "2", { unsure: UNSURE })], true, { t1: "finished" }))).toEqual(["t2"]);
    expect(starts(plan([first(), task("t2", "2")], true, { t1: "finished" }))).toEqual([]);
  });
  it("never says done for an unsure card, and the goal is not at work while only that waits", () => {
    const p = plan([task("t1", "1", { unsure: UNSURE, stage: "progress", finished: FINISHED })], true, { t1: "finished" });
    expect(p.steps).toEqual([]);
    expect(p.active).toBeUndefined();
  });
  it("is not held up by a start that failed", () => {
    const failed = task("t1", "1", { stage: "progress", setup: { steps: [{ key: "start", state: "failed" }] } as never });
    expect(starts(plan([failed, task("t2", "1")]))).toEqual(["t2"]);
  });
});
