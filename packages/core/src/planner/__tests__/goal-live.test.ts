// t57: a goal whose cards are done is checked live as a whole, and only a person marks it reached.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerActor, PlannerRunHistory } from "@squadrant/shared";
import { statusText } from "../status-text.js";
import { REVIEWED, world } from "./helpers.js";
import { setup } from "./run-world.js";

const report = (x: ReturnType<typeof setup>) => readFileSync(x.run()!.report!, "utf-8");
const done = async (x: ReturnType<typeof setup>, id: string) => { await x.up(id); await x.report(id); await x.until(() => x.card(id).stage === "done", `${id} done`); };

describe("the live check of the whole goal", () => {
  it("is one card, made when all cards are done, before the run ends and before the goal check", async () => {
    const x = setup(); x.s.playLive = false;
    await x.goals("t1 > t2"); await x.on();
    await x.act({ type: "task.edit", id: "t1", doneWhen: "It says hello" });
    await done(x, "t1"); await x.tick(); expect(x.s.live).toEqual([]);
    await done(x, "t2"); await x.until(() => x.s.live.length > 0, "the live check");
    const c = x.card("t3");
    expect(c).toMatchObject({ title: "Live check of the whole goal g1", checksGoal: true, goalId: "g1", step: "3", difficulty: "easy", createdBy: { role: "daemon", via: "automatic" } });
    expect(c.text).toMatch(/t1 "Card 1"[^\n]*Done when: It says hello[^]*t2 "Card 2"[^]*cut from develop[^]*Change no code/);
    expect(x.run()?.endedAt).toBeUndefined();
    expect(x.s.commander.join("\n")).not.toContain("Goal check");
    expect(x.s.operator.join("\n")).not.toContain("Mark it reached?");
    // It may not say "finished" without having looked.
    await x.up("t3", false);
    await expect(x.act({ type: "report.finished", id: "t3", note: "fine" }, x.cap("t3"))).rejects.toThrow("No live check");
    const evidence = join(x.dir, "seen"); mkdirSync(evidence); writeFileSync(join(evidence, "review.html"), "<p>seen</p>");
    await x.act({ type: "report.finished", id: "t3", note: "hello is said, t2 breaks it", liveCheck: evidence }, x.cap("t3"));
    await x.until(() => !!x.run()?.endedAt, "the end of the run");
    expect(x.s.live).toEqual(["t3"]);
    expect(report(x)).toContain(`### Live check of the whole goal\n\n- t3 "Live check of the whole goal g1": hello is said, t2 breaks it. Evidence: ${evidence}`);
    expect(report(x).match(/### Done\n\n([^#]*)/)![1]).not.toContain("t3");
    expect(x.s.commander.at(-1)).toMatch(/^Goal check[^]*t3 "Live check of the whole goal g1"[^\n]*It says: hello is said, t2 breaks it/);
    expect(x.s.operator.join("\n")).toContain("Mark it reached?");
    expect(x.w.planner.board().goals[0].state).toBe("open");
  });
  it("is not made while a card is open, and the report says so; it comes when that one is done", async () => {
    const x = setup();
    await x.goals("t1 t2"); await x.on(); await done(x, "t1");
    await x.up("t2"); await x.act({ type: "report.ask", id: "t2", question: "May I?", mustWait: true }, x.cap("t2"));
    await x.until(() => !!x.run()?.endedAt, "the end of the run");
    expect(x.s.live).toEqual([]);
    expect(report(x)).toMatch(/### Live check of the whole goal\n\n- Not made: it comes when all cards are done\. Not done: t2\./);
    await x.act({ type: "task.answer", id: "t2", text: "yes" }); await x.report("t2");
    await x.until(() => x.s.live.length === 1 && x.card("t3").stage === "done", "the live check");
  });
  it("is made again after more work, not after a drop of it, and never for a goal without code", async () => {
    const x = setup();
    await x.goals("t1", "t2"); await x.on(); await done(x, "t1");
    await x.up("t2", false); await x.act({ type: "report.finished", id: "t2", note: "looked into it" }, x.cap("t2"));
    await x.until(() => !!x.run()?.endedAt, "the end of the run"); await x.tick();
    expect(x.s.live).toEqual(["t3"]);
    await x.act({ type: "task.create", title: "More", difficulty: "hard", why: "x", goal: "g1", step: "2" });
    await done(x, "t4"); await x.until(() => x.s.live.length === 2, "the second live check");
    await x.act({ type: "task.drop", id: "t5" }).catch(() => {});
    for (let i = 0; i < 5; i++) await x.tick();
    expect(x.s.live).toEqual(["t3", "t5"]);
  });
});

describe("what the work of a goal left open, in a run (t87)", () => {
  const history = (x: Pick<ReturnType<typeof setup>, "w">) => x.w.planner.runReport(x.w.planner.board().goals[0].scope) as PlannerRunHistory;
  /** g1 with t1 done, its live check t2 under way, and the defect t3 that it filed. */
  const withDefect = async () => {
    const x = setup(); x.s.playLive = false;
    await x.goals("t1"); await x.on(); await done(x, "t1"); await x.up("t2", false);
    await x.act({ type: "task.create", title: "The list jumps", ticket: null }, x.cap("t2"));
    return { ...x, look: async (id: string, note: string) => {
      const evidence = join(x.dir, `seen-${id}`); mkdirSync(evidence); writeFileSync(join(evidence, "review.html"), "<p>seen</p>");
      await x.act({ type: "report.finished", id, note, liveCheck: evidence }, x.cap(id)); await x.until(() => !!x.run()?.endedAt, "the end of the run");
    } };
  };
  it("starts nothing by itself, and stands in the notice, the goal check and the report", async () => {
    const x = await withDefect(); await x.look("t2", "all holds, one defect");
    for (let i = 0; i < 5; i++) await x.tick(60_000);
    expect(x.card("t3")).toMatchObject({ stage: "backlog", followUp: { of: "t2", goal: "g1" } });
    expect([...x.s.starts, ...x.s.live]).toEqual(["t1", "t2"]);
    expect(x.w.planner.board().goals[0]).toMatchObject({ allDone: true, followUps: [{ id: "t3" }] });
    expect(x.s.operator.join("\n")).toContain('all its tasks are done. Mark it reached? 1 follow-up stays open: t3 "The list jumps".');
    expect(x.s.commander.at(-1)).toMatch(/^Goal check[^]*left these follow-ups open[^\n]*\n- t3 "The list jumps" \(found by the live check t2\)/);
    expect(report(x)).toContain('### Follow-ups, left open\n\n- t3 "The list jumps": found by the live check t2');
    expect(report(x)).not.toContain("Cards the sessions filed");
    const { last, runs } = history(x);
    expect(last!.goals[0].followUps).toHaveLength(1); expect(runs[0].n.followUps).toBe(1);
    const short = x.s.operator.find((t) => t.startsWith("Automatic mode,"))!;
    expect(short).toContain("0 waiting for you, 1 follow-up open."); expect(short).toContain('- follow-up of g1: t3 "The list jumps", found by the live check t2');
  });
  it("moved in it is work: it starts, and the goal is checked live again with what is still open", async () => {
    const x = await withDefect();
    await x.act({ type: "task.create", title: "The menu blinks", ticket: null }, x.cap("t2")); await x.look("t2", "two defects");
    await x.act({ type: "task.link", id: "t3", goal: "g1" });
    await done(x, "t3"); await x.until(() => x.s.live.length === 2, "the second live check");
    expect(x.s.starts).toEqual(["t1", "t3"]);
    expect(x.card("t5")).toMatchObject({ checksGoal: true, step: "4" });
    expect(x.card("t5").text).toMatch(/Known and left open[^\n]*\n- t4 "The menu blinks" \(found by the live check t2\)/);
    expect(x.card("t5").text).not.toContain("- t3 \"The list jumps\" (found");
    // One that is decided leaves the report of the last run too, one that was left stays on the reached goal.
    await x.up("t5", false); await x.look("t5", "holds");
    await x.act({ type: "goal.reach", id: "g1" });
    expect(history(x).last!.goals[0].followUps).toMatchObject([{ id: "t4" }]);
    await x.act({ type: "task.drop", id: "t4" });
    expect(history(x).last!.goals[0].followUps).toBeUndefined();
  });
});

describe("where the work is", () => {
  it("stands on the goal, in the status and in the report, as last looked up", async () => {
    const x = setup();
    x.yaml("base: develop\nrunning: git rev-parse HEAD~1\npre-done:\n  - name: Review\n    run: \"true\"\n    review: true\ndone:\n  - name: Merge\n    run: git -C ../p merge -q --no-edit $SQUADRANT_BRANCH\n");
    await x.goals("t1 > t2"); await x.on(); await done(x, "t1"); await done(x, "t2");
    await x.until(() => !!x.run()?.endedAt, "the end of the run");
    await x.w.planner.lookWhere();
    const rows = x.w.planner.board().goals[0].run!.where!.rows;
    expect(rows.map((r) => [r.what, r.state, r.has, r.of])).toEqual([["Merged", "yes", 2, 2], ["In a build", "no", 0, 2], ["Running on this machine", "part", 1, 2]]);
    expect(report(x)).toMatch(/### Where the work is, looked up [^\n]*\n\n- Merged: 2 of 2\. In develop: t1, t2\.\n- In a build: 0 of 2\. In no build found: t1, t2\.\n- Running on this machine: 1 of 2\. [0-9a-f]{40} runs here\. It has t1\. It does not have t2\./);
    expect(statusText(x.w.planner.board())).toContain("merged 2 of 2, in a build 0 of 2, running on this machine 1 of 2");
  });
});

it("a goal is marked reached by no rule: neither automatic mode nor a patrol", () => {
  const x = world(); x.w.workflow = REVIEWED;
  x.act({ type: "goal.create", text: "First", horizon: "week" });
  for (const via of ["automatic", "patrol", "daemon"] as const) expect(() => x.act({ type: "goal.reach", id: "g1" }, { role: "daemon", via } as PlannerActor)).toThrow("only the operator marks a goal reached");
  expect(() => x.act({ type: "goal.reach", id: "g1" }, { role: "commander", via: "mcp" })).toThrow("operator's own words");
  x.act({ type: "goal.reach", id: "g1" });
  expect(x.store.goals("group:shop")[0].state).toBe("reached");
});
