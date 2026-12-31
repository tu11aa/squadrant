// t57: a goal whose cards are done is checked live as a whole, and only a person marks it reached.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerActor, PlannerGoal, PlannerRunHistory, PlannerTask } from "@squadrant/shared";
import { statusText } from "../status-text.js";
import { taskBrief } from "../brief.js";
import { goalLive } from "../goal-live.js";
import { plannerRequest } from "../requests.js";
import { crewRecord, REVIEWED, world } from "./helpers.js";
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
    await x.act({ type: "report.finished", id: "t3", note: "hello is said, t2 breaks it", liveCheck: evidence, liveResult: "partly" }, x.cap("t3"));
    await x.until(() => !!x.run()?.endedAt, "the end of the run");
    expect(x.s.live).toEqual(["t3"]);
    expect(report(x)).toContain(`### Live check of the whole goal\n\n- t3 "Live check of the whole goal g1": partly: hello is said, t2 breaks it. Evidence: ${evidence}`);
    expect(report(x).match(/### Done\n\n([^#]*)/)![1]).not.toContain("t3");
    expect(x.s.commander.at(-1)).toMatch(/^Goal check[^]*t3 "Live check of the whole goal g1"[^\n]*Its result: partly\. It says: hello is said, t2 breaks it/);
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
      await x.act({ type: "report.finished", id, note, liveCheck: evidence, liveResult: "holds" }, x.cap(id)); await x.until(() => !!x.run()?.endedAt, "the end of the run");
    } };
  };
  it("starts nothing by itself, and stands in the notice, the goal check and the report", async () => {
    const x = await withDefect(); await x.look("t2", "all holds, one defect");
    for (let i = 0; i < 5; i++) await x.tick(60_000);
    expect(x.card("t3")).toMatchObject({ stage: "backlog", followUp: { of: "t2", goal: "g1" } });
    expect([...x.s.starts, ...x.s.live]).toEqual(["t1", "t2"]);
    expect(x.w.planner.board().goals[0]).toMatchObject({ allDone: true, followUps: [{ id: "t3" }] });
    expect(x.s.operator.join("\n")).toContain('all its tasks are done. Mark it reached? Live check: holds. 1 follow-up stays open: t3 "The list jumps".');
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

describe("what the live check of the whole goal found (t67)", () => {
  const history = (x: Pick<ReturnType<typeof setup>, "w">) => x.w.planner.runReport(x.w.planner.board().goals[0].scope) as PlannerRunHistory;
  /** g1 with t1 done, and its live check t2 up; `look`: it reports. */
  const checking = async () => {
    const x = setup(); x.s.playLive = false;
    await x.goals("t1"); await x.on(); await done(x, "t1"); await x.up("t2", false);
    let n = 0;
    const look = async (claim: object, note = "the menu is dead") => {
      const evidence = join(x.dir, `seen-${++n}`); mkdirSync(evidence); writeFileSync(join(evidence, "review.html"), "<p>seen</p>");
      await x.act({ type: "report.finished", id: "t2", note, ...("noLiveCheck" in claim ? {} : { liveCheck: evidence }), ...claim }, x.cap("t2"));
      return evidence;
    };
    const asked = () => x.s.commander.filter((t) => t.startsWith("Goal check"));
    return { ...x, look, asked, ended: () => x.until(() => !!x.run()?.endedAt, "the end of the run"), goal: () => x.w.planner.board().goals[0], status: () => statusText(x.w.planner.board()) };
  };
  it("is asked for in the text of its card, word by word, with the command", async () => {
    const { text } = (await checking()).card("t2");
    expect(text).toMatch(/holds: every line holds[^]*partly: [^]*could not be tried[^]*does not hold: none/);
    expect(text).toContain('squadrant crew signal done --message "<which lines hold, which do not>" --live-check <folder> --live-result "<holds, partly or does not hold>"');
  });
  it("is named by the brief of a session without a captain, for this card only", async () => {
    const x = await checking(), brief = (id: string) => taskBrief(x.card(id) as PlannerTask, { alone: { prText: false } });
    expect(brief("t2")).toMatch(/or it is refused: `live_check` [^\n]*with `live_result`/); expect(brief("t1")).not.toContain("live_result");
  });
  it.each([["holds"], ["partly"], ["does not hold"]])("%s: in that word in the file, the short form, the status, the notice and on the goal", async (liveResult) => {
    const x = await checking();
    await expect(x.look({})).rejects.toThrow("No result of the live check");
    expect(x.goal().live).toBeUndefined();
    const evidence = await x.look({ liveResult });
    expect(x.goal().live).toEqual({ project: "alpha", id: "t2", result: liveResult });
    await x.ended();
    expect(report(x)).toContain(`### Live check of the whole goal\n\n- t2 "Live check of the whole goal g1": ${liveResult}: the menu is dead. Evidence: ${evidence}`);
    expect(x.s.operator.find((t) => t.startsWith("Automatic mode,"))).toContain(`\n- live check of the whole goal g1: ${liveResult}. the menu is dead\n`);
    expect(x.s.operator.join("\n")).toContain(`all its tasks are done. Mark it reached? Live check: ${liveResult}.`);
    expect(x.status()).toContain(`mark it reached? Live check: ${liveResult}.`);
    expect(x.status()).toMatch(new RegExp(`Goals this week[^]*live check: ${liveResult}; all its tasks`));
    const { last, runs } = history(x);
    expect(last!.goals[0].live).toMatchObject({ id: "t2", result: liveResult }); expect(runs[0].goals[0]).toMatchObject({ live: true, found: liveResult });
  });
  it("not made: follows from the reason, and stands there once", async () => {
    const x = await checking(); await x.look({ noLiveCheck: "nothing runs here" }, "sorry"); await x.ended();
    expect(x.goal().live).toMatchObject({ result: "not made" });
    expect(report(x)).toContain(`"Live check of the whole goal g1": Not made: nothing runs here. sorry.`);
    expect(x.status()).toContain("Live check: not made.");
    expect(history(x).runs[0].goals[0].found).toBe("not made");
  });
  it("of one that was reported before there was a word is no result, never that it holds", async () => {
    const x = await checking(); await x.look({ liveResult: "holds" }, "3 of 4 hold"); await x.ended();
    const file = join(x.dir, "state/_planner/alpha/tasks/t2.json"), old = JSON.parse(readFileSync(file, "utf-8")) as PlannerTask;
    delete old.finished!.check!.liveResult; writeFileSync(file, JSON.stringify(old)); x.w.planner.stop(); x.w.planner = x.make();
    expect(x.goal().live).toEqual({ project: "alpha", id: "t2" });
    expect(x.status()).toContain("Live check: no result given.");
  });
  it("comes into the report of a run that ended before it did", async () => {
    const x = await checking(); await x.act({ type: "mode.set", mode: "manual" }); await x.ended();
    expect(history(x).last!.goals[0].live).not.toHaveProperty("result");
    await x.look({ liveResult: "does not hold" });
    expect(history(x).last!.goals[0].live).toMatchObject({ result: "does not hold" });
  });
  it("is not said to be still to come once it is there, also when Manual asks for no goal check", async () => {
    const x = await checking(), check = () => history(x).last!.goals[0].check;
    await x.act({ type: "report.ask", id: "t2", question: "Which port?", mustWait: true }, x.cap("t2")); await x.ended();
    await x.act({ type: "mode.set", mode: "manual" }); expect(check()?.text).toContain("it comes when the live check");
    await x.act({ type: "task.answer", id: "t2", text: "7878" }); await x.look({ liveResult: "partly" });
    expect(history(x).last!.goals[0].live).toMatchObject({ result: "partly" }); expect(check()).toBeUndefined();
    expect(x.asked()).toEqual([]);
  });
  it("arrives from a crew too, also when its signal was kept while the daemon was down", async () => {
    const x = await checking(); await expect(x.look({})).rejects.toThrow(); // makes the folder
    x.w.planner.holder("alpha", "t2", { role: "crew", name: "t2", crewTaskId: "c1", agent: "claude", cwd: x.root }, true); x.s.crews.c1 = crewRecord("c1", "working");
    const claim = { liveCheck: join(x.dir, "seen-1"), liveResult: "partly" }, found = () => (x.card("t2") as PlannerTask).checked?.liveResult;
    const check = (more: object) => plannerRequest({ planner: x.w.planner }, { kind: "planner-check", project: "alpha", crewTaskId: "c1", ...more });
    await expect(check({ liveCheck: claim.liveCheck })).rejects.toThrow("No result of the live check");
    await check(claim); expect(found()).toBe("partly");
    await x.w.planner.checkKept({ project: "alpha", at: x.s.now, taskId: "c1", signal: "done", ...claim, liveResult: "holds" }); expect(found()).toBe("holds");
  });
  it("is old once more work came into the goal; the newest card counts, a dropped one does not", () => {
    const g = { id: "g1" } as PlannerGoal, t = (id: string, o: object) => ({ id, project: "alpha", goal: "g1", stage: "done", createdAt: 1, ...o }) as PlannerTask;
    const check = (id: string, createdAt: number, liveResult: string, o: object = {}) => t(id, { checksGoal: true, createdAt, finished: { check: { liveCheck: "/x", liveResult } }, ...o });
    const work = t("t1", { endedAt: 5 }), first = check("t2", 6, "partly");
    expect(goalLive(g, [work, first])).toEqual({ project: "alpha", id: "t2", result: "partly" });
    expect(goalLive(g, [work, first, t("t3", { stage: "progress" })])).toMatchObject({ old: true });
    expect(goalLive(g, [work, first, t("t3", { endedAt: 7 })])).toMatchObject({ id: "t2", old: true });
    expect(goalLive(g, [work, check("t10", 8, "holds"), first, t("t3", { endedAt: 7 })])).toEqual({ project: "alpha", id: "t10", result: "holds" });
    expect(goalLive(g, [work, check("t10", 8, "holds", { stage: "dropped" }), first])).toMatchObject({ id: "t2" });
    expect(goalLive(g, [work, check("t10", 8, "holds", { stage: "progress", finished: undefined }), first])).toBeUndefined();
  });

  it("is waited for by the goal check, which is made once, with the result", async () => {
    const x = await checking();
    await x.act({ type: "report.ask", id: "t2", question: "Which port?", mustWait: true }, x.cap("t2")); await x.ended(); await x.tick(); await x.tick();
    expect(x.asked()).toEqual([]);
    expect(report(x)).toMatch(/### Goal check[^\n]*\n\n- Not made: it comes when the live check of the whole goal has a result\./);
    await x.act({ type: "task.answer", id: "t2", text: "7878" }); await x.look({ liveResult: "does not hold" });
    await x.until(() => x.asked().length > 0, "the goal check"); await x.ended(); await x.tick(); await x.tick();
    expect(x.asked()).toHaveLength(1);
    expect(x.asked()[0]).toContain("Its result: does not hold. It says: the menu is dead");
  });
  it("is not waited for once its card is dropped", async () => {
    const x = await checking();
    await x.act({ type: "report.ask", id: "t2", question: "Which port?", mustWait: true }, x.cap("t2")); await x.ended(); await x.tick();
    await x.act({ type: "task.drop", id: "t2" }); await x.until(() => x.asked().length > 0, "the goal check"); await x.tick();
    expect(x.asked()).toHaveLength(1);
    expect(history(x).last!.goals[0].check).toEqual({ text: "Not made: the commander has not answered." });
  });
  it("is read again when it is made again: the verdict on the one before is gone", async () => {
    const x = await checking(); await x.look({ liveResult: "partly" }); await x.until(() => x.asked().length > 0, "the goal check"); await x.ended();
    await x.act({ type: "goal.check", id: "g1", verdict: "partly", text: "the menu" }, { role: "commander", via: "mcp" });
    await x.act({ type: "task.reopen", id: "t2" }); await x.act({ type: "task.start", id: "t2" }); await x.tick(); await x.tick(); expect(x.asked()).toHaveLength(1);
    await x.look({ liveResult: "holds" }, "all of it");
    expect(x.goal().run!.check).toBeUndefined();
    expect(x.events().at(-1)).toMatchObject({ kind: "goal.live-check", goal: "g1", text: expect.stringContaining("the goal check is asked again") });
    await x.until(() => x.asked().length === 2, "the second goal check");
    expect(x.asked()[1]).toContain("Its result: holds. It says: all of it");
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
