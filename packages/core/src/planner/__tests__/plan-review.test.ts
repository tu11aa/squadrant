// t57: the review of a plan before automatic mode accepts it: the prompt, the answer, and what a card goes through.
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { planReviewPrompt, planReviewResult, planStep } from "../plan-review.js";
import { statusText } from "../status-text.js";
import { setup } from "./run-world.js";

describe("the prompt", () => {
  it("holds the card, the goal, the plan and what was found before, as data, and when only the operator may accept", () => {
    const p = planReviewPrompt({ card: { id: "t1", title: "A list", text: "Show the rows.", doneWhen: "At most 10 rows", plan: "one query" }, goal: "Fewer questions", before: ["no limit"], tag: "x1" });
    for (const s of ["A list", "Show the rows.", "Done when: At most 10 rows", "one query", "Fewer questions", "- no limit", "VERDICT: PASS", "VERDICT: FAIL", "VERDICT: OPERATOR", "cannot be undone"]) expect(p).toContain(s);
    expect(p.indexOf("<data-x1>")).toBeLessThan(p.indexOf("Fewer questions"));
    expect(p.lastIndexOf("</data-x1>")).toBeGreaterThan(p.indexOf("one query"));
  });
});

describe("the answer", () => {
  it("is one of three, and no answer when it has no verdict or names nothing", () => {
    expect(planReviewResult("**VERDICT: PASS**", "claude opus")).toEqual({ state: "passed", by: "claude opus" });
    expect(planReviewResult("VERDICT: FAIL\n- no limit\n- no test", "claude opus")).toEqual({ state: "failed", by: "claude opus", findings: ["no limit", "no test"] });
    expect(planReviewResult("VERDICT: OPERATOR\n- it deletes data", "claude opus")).toMatchObject({ state: "operator", findings: ["it deletes data"] });
    for (const text of ["fine by me", "VERDICT: FAIL", "VERDICT: OPERATOR", ""]) expect(planReviewResult(text, "claude opus").state).toBe("missed");
  });
});

const FAIL = { state: "failed" as const, by: "claude opus", findings: ["no limit is named"] };
const PASS = { state: "passed" as const, by: "claude opus" };
/** t1 is at work on Automatic; `plan` reports one. */
async function planning() {
  const x = setup();
  await x.goals("t1"); await x.on(); await x.up("t1");
  const plan = (note = "this way") => x.act({ type: "report.plan-ready", id: "t1", note }, x.cap("t1"));
  const kinds = () => x.events().filter((e) => e.kind.startsWith("plan.")).map((e) => e.kind);
  return { ...x, plan, kinds };
}

describe("a plan parked for the operator", () => {
  const by = "claude sonnet, WEAKER than the builder's claude opus";
  const parked = (r: object) => (planStep({ plan: { note: "x", at: 5 }, planReview: { plan: 5, at: 0, failed: 0, missed: 0, by, findings: ["no limit."], ...r } } as never, 0) as { reason: string }).reason;
  it("names who reviewed it, and says when that is a weaker model", () => {
    expect(parked({ state: "operator" })).toBe(`its plan needs your yes (reviewed by ${by}): no limit`);
    expect(parked({ state: "failed", failed: 3 })).toBe(`the review by ${by} turned its plan down 3 times. Last: no limit`);
    expect(parked({ state: "missed", missed: 3 })).toBe(`its plan could not be reviewed (3 tries, the last by ${by}). Last: no limit`);
  });
  it("names nobody when no reviewer is recorded", () => {
    expect(parked({ state: "missed", missed: 3, by: undefined })).toBe("its plan could not be reviewed (3 tries). Last: no limit");
  });
});

describe("a plan on Automatic", () => {
  it("is accepted only after a fresh agent passed it, and the report names the reviewer", async () => {
    const x = await planning();
    x.s.reviews = [`while [ ! -f ${join(x.dir, "go")} ]; do sleep 0.02; done; echo '{"planReview":{"state":"passed","by":"claude opus"}}'`];
    await x.plan(); await x.tick(); await x.tick();
    expect(x.card("t1")).toMatchObject({ stage: "planning", column: "planning", planReview: { state: "running" } });
    expect(x.card("t1").waiting).toBeUndefined();
    expect(statusText(x.w.planner.board())).toContain("its plan is being reviewed");
    expect(x.s.operator.join("\n")).not.toContain("has a plan ready");
    const { writeFileSync } = await import("node:fs"); writeFileSync(join(x.dir, "go"), "");
    await x.until(() => x.card("t1").stage === "progress", "the plan accepted");
    expect(x.kinds()).toEqual(["plan.ready", "plan.reviewed", "plan.accepted"]);
    expect(x.s.reviewed).toEqual(["t1"]);
    expect(existsSync(join(x.dir, "state/_planner/alpha/runs/t1/plan.log"))).toBe(true);
    await x.report("t1"); await x.until(() => !!x.run()?.endedAt, "the end of the run");
    expect(readFileSync(x.run()!.report!, "utf-8")).toContain('- t1 "Card 1": its plan was accepted after a review by claude opus: this way');
  });
  it("that is turned down goes back to its captain with the findings, and the next one is reviewed anew", async () => {
    const x = await planning(); x.s.reviews = [FAIL, PASS];
    await x.plan();
    await x.until(() => !x.card("t1").plan, "the plan sent back"); await x.tick(); await x.tick();
    expect(x.s.sent.at(-1)).toMatch(/^t1: Automatic mode wants the plan changed:[^]*claude opus[^]*- no limit is named\n\nChange the plan, or say/);
    expect(x.card("t1")).toMatchObject({ stage: "planning", planReview: { state: "failed", failed: 1 } });
    await x.plan("at most 10");
    await x.until(() => x.card("t1").stage === "progress", "the second plan accepted");
    await x.report("t1"); await x.until(() => !!x.run()?.endedAt, "the end of the run");
    expect(readFileSync(x.run()!.report!, "utf-8")).toMatch(/### Failed and sent back\n\n- t1 "Card 1": sent back 1 time\n {2}- Plan sent back: .*no limit is named\n/);
  });
  it("turned down three times is the operator's, with the plan still there; after their word it is reviewed again", async () => {
    const x = await planning(); x.s.reviews = [FAIL];
    for (let n = 0; n < 2; n++) { await x.plan(); await x.until(() => !x.card("t1").plan, "sent back"); }
    await x.plan(); await x.until(() => !!x.card("t1").parked, "the parking");
    expect(x.card("t1")).toMatchObject({ column: "waiting", plan: { note: "this way" }, parked: { reason: expect.stringMatching(/turned its plan down 3 times\. Last: no limit is named/) } });
    await x.tick(); expect(x.s.reviewed).toHaveLength(3);
    await x.act({ type: "task.accept-plan", id: "t1" });
    expect(x.card("t1")).toMatchObject({ stage: "progress" }); expect(x.card("t1").parked).toBeUndefined();
  });
  it("is parked at once when only the operator may accept it", async () => {
    const x = await planning(); x.s.reviews = [{ state: "operator", by: "claude opus", findings: ["the card says they see it first"] }];
    await x.plan(); await x.until(() => !!x.card("t1").parked, "the parking");
    expect(x.card("t1").parked!.reason).toContain("needs your yes (reviewed by claude opus): the card says they see it first");
    expect(x.card("t1").stage).toBe("planning");
  });
  it("is never accepted for want of a reviewer: tried again after ten minutes, then parked", async () => {
    const x = await planning(); x.s.reviews = ["echo 'API Error: overloaded'; exit 1"];
    await x.plan(); await x.until(() => x.card("t1").planReview?.state === "missed", "no answer");
    for (let i = 0; i < 5; i++) await x.tick();
    expect(x.s.reviewed).toHaveLength(1); expect(x.card("t1").waiting).toBeUndefined();
    await x.tick(10 * 60_000); await x.until(() => x.card("t1").planReview?.missed === 2, "the second try");
    await x.tick(10 * 60_000); await x.until(() => !!x.card("t1").parked, "the parking");
    expect(x.card("t1").parked!.reason).toMatch(/could not be reviewed \(3 tries\)\. Last: .*overloaded/);
  });
  it("whose review ran when the daemon stopped is reviewed again, uncounted", async () => {
    const x = await planning(); x.s.reviews = ["sleep 20", PASS];
    await x.plan(); await x.until(() => x.card("t1").planReview?.state === "running", "the review");
    x.w.planner.stop(); x.w.planner = x.make(); x.w.planner.boot();
    await x.until(() => x.card("t1").stage === "progress", "the plan accepted");
    expect(x.card("t1").planReview).toMatchObject({ state: "passed", missed: 0 });
  });
  it("whose answer could not be kept is reviewed again, without a restart, and parked after the third (t67)", async () => {
    // What is no answer at all breaks the recording of it: the card goes on saying that its review runs.
    const x = await planning(); x.s.reviews = ["echo '{\"planReview\":null}'"];
    await x.plan(); await x.until(() => x.s.reviewed.length === 1, "the review"); await new Promise((r) => setTimeout(r, 200)); await x.tick();
    expect(x.card("t1").planReview).toMatchObject({ state: "running", missed: 0 });
    await x.tick(20 * 60_000); expect(x.card("t1").planReview?.state).toBe("running"); // its own limit speaks first
    for (const n of [2, 3]) {
      await x.tick(60_000); await x.tick(); expect(x.card("t1").planReview).toMatchObject({ state: "missed", missed: n - 1 });
      await x.tick(10 * 60_000); await x.until(() => x.s.reviewed.length === n, `try ${n}`); await new Promise((r) => setTimeout(r, 200));
      await x.tick(20 * 60_000);
    }
    await x.tick(60_000); await x.until(() => !!x.card("t1").parked, "the parking");
    expect(x.card("t1").parked!.reason).toMatch(/could not be reviewed \(3 tries\)\. Last: .*no answer/);
    expect(x.s.reviewed).toHaveLength(3); expect(x.card("t1").stage).toBe("planning");
  });
  it("whose reviewer never ends is reviewed again, and what the first one says later changes nothing (t67)", async () => {
    const x = await planning();
    // It takes no notice of being stopped, and is killed only seconds later.
    x.s.reviews = ["trap '' TERM; for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15 16 17 18 19 20 21 22 23 24 25; do sleep 0.2; done; echo '{\"planReview\":{\"state\":\"passed\"}}'", FAIL];
    await x.plan(); await x.until(() => x.card("t1").planReview?.state === "running", "the review");
    await x.tick(21 * 60_000 + 1000); expect(x.card("t1").planReview).toMatchObject({ state: "missed", missed: 1 });
    await x.tick(10 * 60_000); await x.tick();
    expect(x.s.reviewed).toHaveLength(2);
    await x.until(() => !x.card("t1").plan, "the answer of the second");
    expect(x.card("t1").planReview).toMatchObject({ state: "failed", failed: 1 });
  });
  it("waits for the operator like any other when the mode is turned down meanwhile, and a late answer changes nothing", async () => {
    const x = await planning(); x.s.reviews = ["sleep 0.2; echo '{\"planReview\":{\"state\":\"passed\"}}'"];
    await x.plan(); await x.until(() => x.card("t1").planReview?.state === "running", "the review");
    await x.act({ type: "mode.set", mode: "manual" }); await x.tick();
    expect(x.card("t1").waiting?.kind).toBe("plan"); expect(x.card("t1").planReview).toBeUndefined();
    for (let i = 0; i < 100; i++) await x.tick();
    expect(x.card("t1").stage).toBe("planning");
  });
  it("is not judged by the review of the plan before it", async () => {
    const x = await planning(); x.s.reviews = ["sleep 20", FAIL];
    await x.plan("one"); await x.until(() => x.card("t1").planReview?.state === "running", "the review");
    await x.plan("two");
    await x.until(() => !x.card("t1").plan, "the second one read");
    expect(x.s.reviewed).toHaveLength(2);
  });
});
