// t35 part 3 on a real repo, tick by tick: the wait for the yes, the safer plan and the goal check.
import { describe, expect, it } from "vitest";
import { setup } from "./run-world.js";

const MIN = 60_000;
/** Three cards, one goal in the run without its go, and its proposal. */
async function proposed(o: { waitMinutes?: number } = {}) {
  const x = setup(o);
  for (const n of [1, 2, 3]) await x.act({ type: "task.create", title: `Card ${n}`, difficulty: "hard", why: "x" });
  await x.act({ type: "goal.create", text: "Goal 1", horizon: "week" });
  await x.act({ type: "goal.include", id: "g1" });
  await x.act({ type: "goal.propose", id: "g1", order: "t1 t2 > t3", safer: "t1 > t2 > t3" }, { role: "commander", via: "mcp" });
  const goal = () => x.w.planner.board().goals[0];
  return { ...x, goal };
}

describe("the wait for the yes", () => {
  it("counts down only on Automatic, shows until when, and then runs the safer plan", async () => {
    const x = await proposed();
    await x.tick(60 * MIN);
    expect(x.goal().run).toMatchObject({ place: 0 });
    expect(x.goal().run!.goAt).toBeUndefined();
    expect(x.goal().run!.waitsUntil).toBeUndefined();
    await x.on();
    const since = x.s.now;
    await x.tick(14 * MIN);
    expect(x.goal().run!.goAt).toBeUndefined();
    expect(x.goal().run!.waitsUntil).toBe(since + 15 * MIN);
    expect(x.s.awake).toBe(true);
    await x.tick(2 * MIN);
    expect(x.goal().run!.saferSince).toBeGreaterThan(0);
    expect(x.goal().phases!.map((p) => p.cards.map((c) => c.id))).toEqual([["t1"], ["t2"], ["t3"]]);
    expect(x.events().filter((e) => e.kind === "goal.safer")).toHaveLength(1);
    expect(x.s.operator.filter((t) => t.includes("safer plan"))).toHaveLength(1);
  });
  it("is over with a go", async () => {
    const x = await proposed();
    await x.on();
    await x.act({ type: "goal.go", id: "g1" });
    await x.tick(60 * MIN);
    expect(x.goal().run!.saferSince).toBeUndefined();
    expect(x.goal().phases!.map((p) => p.cards.map((c) => c.id))).toEqual([["t1", "t2"], ["t3"]]);
  });
  it("gives a goal with phases and no proposal the plan it has, and leaves one without a plan waiting", async () => {
    const x = setup({ waitMinutes: 5 });
    for (const n of [1, 2]) await x.act({ type: "task.create", title: `Card ${n}`, difficulty: "hard", why: "x" });
    await x.act({ type: "goal.create", text: "No plan", horizon: "week" });
    await x.act({ type: "goal.create", text: "Planned", horizon: "week" });
    await x.act({ type: "goal.order", id: "g2", order: "t1 t2" });
    await x.act({ type: "goal.include", id: "g1" });
    await x.act({ type: "goal.include", id: "g2" });
    await x.on();
    await x.tick(6 * MIN);
    const [none, has] = x.w.planner.board().goals;
    expect(none.run!.goAt).toBeUndefined();
    expect(has.run!.saferSince).toBeGreaterThan(0);
    await x.until(() => x.s.starts.includes("t1"), "the start of t1");
    expect(x.s.operator.filter((t) => t.includes("no plan was made"))).toHaveLength(1);
  });
});
