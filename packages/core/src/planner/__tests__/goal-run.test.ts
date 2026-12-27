// t35 part 3 on a real repo, tick by tick: the wait for the yes, the safer plan and the goal check.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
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

const REVIEW_AND_PUSH = "base: develop\npre-done:\n  - name: Review\n    run: echo review >> ../ran\n    review: true\n  - name: Push\n    run: echo push >> ../ran\ndone:\n  - name: Ship\n    run: echo ship >> ../ran\n";
const UNSURE = { why: "no limit was named", reading: "at most 10 rows" };
/** t1 sure, t2 unsure, t3 unsure and after t2, t4 sure; the safer plan runs. */
async function safer(o: { waitMinutes?: number } = {}) {
  const x = setup({ waitMinutes: 1, ...o });
  x.yaml(REVIEW_AND_PUSH);
  for (const n of [1, 2, 3, 4]) await x.act({ type: "task.create", title: `Card ${n}`, difficulty: "hard", why: "x", ...(n === 2 || n === 3 ? { unsure: UNSURE } : {}) });
  await x.act({ type: "goal.create", text: "Goal 1", horizon: "week" });
  await x.act({ type: "goal.include", id: "g1" });
  await x.act({ type: "goal.propose", id: "g1", order: "t1 t2 t4 > t3", safer: "t1 t2 t4 > t3" });
  await x.on();
  await x.tick(2 * MIN);
  const ran = () => (existsSync(join(x.dir, "ran")) ? readFileSync(join(x.dir, "ran"), "utf-8").trim().split("\n") : []);
  return { ...x, ran };
}

describe("the safer run", () => {
  it("runs one card at a time, sure ones first, and leaves an unsure card local and waiting", async () => {
    const x = await safer();
    await x.up("t1");
    await x.tick(); await x.tick();
    expect(x.s.starts).toEqual(["t1"]);
    await x.report("t1");
    await x.until(() => x.card("t1").stage === "done", "t1 done");
    await x.up("t4");
    expect(x.s.starts).toEqual(["t1", "t4"]);
    await x.report("t4");
    await x.until(() => x.card("t4").stage === "done", "t4 done");
    await x.up("t2");
    expect(x.w.planner.brief("alpha", "t2").brief).toMatch(/at most 10 rows[^]*do not push/);
    const before = x.ran().length;
    await x.report("t2");
    await x.until(() => x.card("t2").waiting?.kind === "finished", "t2 waits");
    expect(x.ran().slice(before)).toEqual(["review"]);
    expect(x.card("t2").waiting!.text).toMatch(/at most 10 rows/);
    expect(x.card("t2").waiting!.text).not.toContain("..");
    // The next unsure card starts when this one is finished, not done; its phase does not wait for that.
    await x.up("t3");
    expect(x.card("t2").stage).not.toBe("done");
  });
  it("runs the left-out steps and then Done when the operator says done", async () => {
    const x = await safer();
    for (const id of ["t1", "t4"]) { await x.up(id); await x.report(id); await x.until(() => x.card(id).stage === "done", `${id} done`); }
    await x.up("t2"); await x.report("t2");
    await x.until(() => x.card("t2").waiting?.kind === "finished", "t2 waits");
    const before = x.ran().length;
    const r = await x.act({ type: "task.done", id: "t2" });
    expect(r.message).toMatch(/Push/);
    await x.until(() => x.card("t2").stage === "done", "t2 done");
    expect(x.ran().slice(before)).toEqual(["push", "ship"]);
  });
  it("keeps a done that is said while the review runs, and still runs what was left out", async () => {
    const x = await safer();
    for (const id of ["t1", "t4"]) { await x.up(id); await x.report(id); await x.until(() => x.card(id).stage === "done", `${id} done`); }
    await x.up("t2");
    const before = x.ran().length;
    await x.report("t2");
    await x.act({ type: "task.done", id: "t2" });
    await x.until(() => x.card("t2").stage === "done", "t2 done");
    expect(x.ran().slice(before)).toEqual(["review", "push", "ship"]);
  });
  it("holds only the later phases for a parked card", async () => {
    const x = await safer();
    await x.up("t1");
    await x.act({ type: "task.park", id: "t1", reason: "stuck" });
    await x.up("t4");
    expect(x.s.starts).toEqual(["t1", "t4"]);
  });
  it("runs like the others after a go: the unsure marks are gone", async () => {
    const x = await safer();
    await x.act({ type: "goal.go", id: "g1" });
    await x.until(() => ["t1", "t2", "t4"].every((id) => x.s.starts.includes(id)), "all of phase 1");
    expect(x.card("t2").unsure).toBeUndefined();
  });
  it("says in the report what an unsure card waits for, and which goal had no plan", async () => {
    const x = await safer();
    await x.act({ type: "goal.create", text: "Loose", horizon: "week" });
    await x.act({ type: "goal.include", id: "g2" });
    for (const id of ["t1", "t4"]) { await x.up(id); await x.report(id); await x.until(() => x.card(id).stage === "done", `${id} done`); }
    for (const id of ["t2", "t3"]) { await x.up(id); await x.report(id); await x.until(() => x.card(id).waiting?.kind === "finished", `${id} waits`); }
    await x.tick(2 * MIN);
    await x.until(() => !!x.run()?.endedAt, "the end of the run");
    const text = readFileSync(x.run()!.report!, "utf-8");
    expect(text).toMatch(/Waiting for you[^]*t2 "Card 2"[^\n]*no limit was named[^\n]*at most 10 rows/);
    expect(text).toMatch(/Loose[^]*No plan was made/);
  });
});

describe("the goal check", () => {
  it("is asked once when nothing can move, with the done-when lines, and lands in the report", async () => {
    const x = setup();
    await x.act({ type: "task.create", title: "Card 1", difficulty: "hard", why: "x", doneWhen: "It says hello" });
    await x.act({ type: "goal.create", text: "Goal 1", horizon: "week" });
    await x.act({ type: "goal.order", id: "g1", order: "t1" });
    await x.act({ type: "goal.include", id: "g1", go: true });
    await x.on();
    await x.up("t1");
    await x.tick();
    expect(x.s.commander.filter((t) => t.startsWith("Goal check"))).toHaveLength(0);
    await x.report("t1");
    await x.until(() => !!x.run()?.endedAt, "the end of the run");
    await x.tick(); await x.tick();
    const asked = x.s.commander.filter((t) => t.startsWith("Goal check"));
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatch(/t1 "Card 1": done[^\n]*crew\/t1[^]*Done when: It says hello[^]*develop[^]*goal\.check/);
    const report = () => readFileSync(x.run()!.report!, "utf-8");
    expect(report()).toMatch(/### Goal check[^]*Not made/);
    await expect(x.act({ type: "goal.check", id: "g1", verdict: "met", text: "all there" })).rejects.toThrow("refused");
    await x.act({ type: "goal.check", id: "g1", verdict: "partly", text: "hello is missing a name" }, { role: "commander", via: "mcp" });
    expect(report()).toMatch(/### Goal check[^]*partly: hello is missing a name/);
    expect(x.events().some((e) => e.kind === "goal.checked")).toBe(true);
    expect(x.w.planner.board().goals[0].state).toBe("open");
  });
});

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
