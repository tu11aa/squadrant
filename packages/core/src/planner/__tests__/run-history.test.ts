// t63: a report lists the goals its run was for, and the reports of the last 30 days are kept as they were.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { PlannerRunHistory, PlannerRunReport } from "@squadrant/shared";
import { reportData, writeRunReport } from "../report.js";
import { WED } from "./helpers.js";
import { setup } from "./run-world.js";

type World = ReturnType<typeof setup>;
const SCOPE = "project:alpha", DAY = 86_400_000;
const history = (x: World) => x.w.planner.runReport(SCOPE) as PlannerRunHistory;
const one = (x: World, at: number) => x.w.planner.runReport(SCOPE, at) as PlannerRunReport;
const ids = (r: { goals: { id: string }[] }) => r.goals.map((g) => g.id);
const kept = (x: World) => join(x.dir, "state/_planner/_runs/project-alpha");
const ended = (x: World) => x.until(() => !!x.run()?.endedAt, "the end of the run");
const done = async (x: World, id: string) => { await x.up(id); await x.report(id); await x.until(() => x.card(id).stage === "done", `${id} done`); };
/** The next goal, with one new card, in the run and with its go. */
const goal = async (x: World, id: string, card: string) => {
  await x.act({ type: "task.create", title: `Card ${card}`, difficulty: "hard", why: "x" });
  await x.act({ type: "goal.create", text: `Goal ${id}`, horizon: "week" });
  await x.act({ type: "goal.order", id, order: card });
  await x.act({ type: "goal.include", id, go: true });
};
/** g1 is done in a first run; g2 in one that began an hour later. */
async function twoRuns() {
  const x = setup();
  await x.goals("t1"); await x.on(); await done(x, "t1"); await ended(x);
  const first = x.run()!.startedAt;
  await x.tick(3_600_000);
  await goal(x, "g2", "t3"); await done(x, "t3"); await ended(x);
  return { x, first };
}

describe("the goals of a run", () => {
  it("are those it was for: a goal finished in an earlier run is in none of its forms", async () => {
    const { x, first } = await twoRuns();
    const { last, runs } = history(x);
    expect(ids(last!)).toEqual(["g2"]);
    expect(runs.map((r) => [r.run.startedAt, ids(r)])).toEqual([[x.run()!.startedAt, ["g2"]], [first, ["g1"]]]);
    const text = readFileSync(x.run()!.report!, "utf-8");
    expect(text).toContain("[g2]"); expect(text).not.toContain("[g1]");
    expect(x.s.operator.filter((o) => o.startsWith("Automatic mode, ")).at(-1)).toMatch(/: 1 done, /);
  });
  it("has a goal with a go that the run did not come to, and one that got no plan", async () => {
    const x = setup({ sessions: 1, waitMinutes: 1 });
    await x.goals("t1", "t2"); await x.act({ type: "goal.create", text: "Later", horizon: "week" }); await x.act({ type: "goal.include", id: "g3" });
    await x.on(); await x.up("t1");
    expect(ids(history(x).last!)).toEqual(["g1", "g2"]);
    await x.tick(120_000); await x.until(() => ids(history(x).last!).includes("g3"), "no plan");
    expect(history(x).last!.goals[2]).toMatchObject({ id: "g3", note: expect.stringContaining("No plan was made") });
  });
  it("leaves out a finished goal of which only a crew's card is open still", async () => {
    const x = setup();
    await x.goals("t1"); await x.on(); await x.up("t1");
    const crew = (await x.act({ type: "task.create", title: "A crew's part", parent: "t1", step: "1" }, x.cap("t1"))).task!.id;
    await x.report("t1"); await ended(x); expect(x.card("t1").stage).toBe("done"); expect(x.card(crew).stage).not.toBe("done");
    await x.tick(3_600_000); await goal(x, "g2", "t4"); await x.up("t4");
    expect(ids(history(x).last!)).toEqual(["g2"]);
  });
  it("leaves out the goal a card was moved to while the run lasted, and has the one it left", async () => {
    const x = setup();
    await x.goals("t1"); await x.act({ type: "goal.create", text: "Another", horizon: "week" }); await x.on(); await x.up("t1");
    await x.act({ type: "task.link", id: "t1", goal: "g2" }); await ended(x);
    expect(ids(history(x).last!)).toEqual(["g1"]); expect(ids(one(x, x.run()!.startedAt))).toEqual(["g1"]);
  });
  it("leaves out a goal that got no plan after the run had ended", async () => {
    const x = setup({ waitMinutes: 1 });
    await x.goals("t1"); await x.on(); await done(x, "t1"); await ended(x); const first = x.run()!.startedAt;
    await x.act({ type: "goal.create", text: "Later", horizon: "week" }); await x.act({ type: "goal.include", id: "g2" });
    await x.until(() => !!x.w.planner.board().goals.find((g) => g.id === "g2")!.run!.noPlanAt, "no plan");
    expect(ids(history(x).last!)).toEqual(["g1"]);
    await x.act({ type: "goal.check", id: "g1", verdict: "met", text: "all" }, { role: "commander", via: "mcp" });
    expect(readFileSync(x.run()!.report!, "utf-8")).not.toContain("[g2]");
    await goal(x, "g3", "t3"); await x.until(() => x.run()!.startedAt !== first, "the next run");
    expect(ids(one(x, first))).toEqual(["g1"]);
  });
  it("leaves out a goal finished before, also when it gets a new card, or one of its cards back, during or after the run", async () => {
    const { x } = await twoRuns();
    const spare = async (title: string) => { await x.act({ type: "task.create", title, difficulty: "hard", why: "x", goal: "g1", step: "2" }); };
    await x.act({ type: "mode.set", mode: "manual" });
    await spare("After it"); await x.act({ type: "task.reopen", id: "t1" });
    expect(x.w.planner.board().goals[0]).toMatchObject({ id: "g1", state: "open", run: { goAt: expect.any(Number) } });
    expect(ids(history(x).last!)).toEqual(["g2"]);
  });
  it("has a goal that got its go while the run lasted, with a card made then", async () => {
    const x = setup({ sessions: 1 });
    await x.goals("t1"); await x.on(); await x.up("t1");
    await goal(x, "g2", "t2"); await x.tick();
    expect(ids(history(x).last!)).toEqual(["g1", "g2"]);
  });
  it("leaves out a goal that was reached before, also when a card of it is still open", async () => {
    const x = setup();
    await x.goals("t1 t2"); await x.on(); await x.up("t1"); await x.up("t2");
    for (const id of ["t1", "t2"]) await x.act({ type: "report.ask", id, question: "May I?", mustWait: true }, x.cap(id));
    await ended(x); await x.act({ type: "goal.reach", id: "g1", withOpen: true }); await x.tick(60_000);
    await goal(x, "g2", "t3"); await x.up("t3");
    expect(ids(history(x).last!)).toEqual(["g2"]);
  });
});

describe("the runs that are kept", () => {
  it("say what they said, whatever happened to their cards later; what came before the next run is in them", async () => {
    const x = setup();
    await x.goals("t1 t2", "t3"); await x.on(); await x.up("t1"); await x.up("t2");
    for (const id of ["t1", "t2"]) await x.act({ type: "report.ask", id, question: `Delete ${id}?`, mustWait: true }, x.cap(id));
    await done(x, "t3"); await ended(x); const first = x.run()!.startedAt;
    expect(history(x).runs[0]).toMatchObject({ n: { done: 1, waits: 2 } });
    // One card is finished by the operator's word, the other is answered: that begins the next run.
    await x.act({ type: "task.done", id: "t2", noWorkflow: true }); await x.until(() => x.card("t2").stage === "done", "t2 done");
    await x.act({ type: "task.answer", id: "t1", text: "yes" });
    await x.until(() => x.run()!.startedAt !== first, "the next run");
    const was = one(x, first);
    expect(was.goals[0].waits).toEqual([expect.objectContaining({ id: "t1", says: "Delete t1?" })]);
    expect(was.goals[0].done.map((d) => d.id)).toEqual(["t2"]); expect(was.goals[0].done[0].at).toBeGreaterThan(was.run.endedAt!);
    expect(one(x, x.run()!.startedAt).goals.flatMap((g) => g.done)).toEqual([]);
    await x.report("t1"); await x.until(() => x.card("t1").stage === "done", "t1 done"); await ended(x);
    expect(one(x, first)).toEqual(was);
    expect(was.run).not.toHaveProperty("toldAt");
    expect(readFileSync(was.run.report!, "utf-8")).toContain("Delete t1?");
  });
  it("keep what waited at the end also when it is answered and no run follows: a goal check and the morning do not take it away", async () => {
    const x = setup();
    await x.goals("t1 t2"); await x.on(); await x.up("t1"); await x.up("t2");
    for (const id of ["t1", "t2"]) await x.act({ type: "report.ask", id, question: `Delete ${id}?`, mustWait: true }, x.cap(id));
    await ended(x); const first = x.run()!.startedAt;
    await x.act({ type: "mode.set", mode: "manual" }); await x.act({ type: "task.answer", id: "t1", text: "yes" });
    const said = () => (JSON.parse(readFileSync(join(kept(x), `${first}.json`), "utf-8")) as PlannerRunReport).goals[0].waits.map((w) => w.says);
    await x.act({ type: "goal.check", id: "g1", verdict: "partly", text: "half" }, { role: "commander", via: "mcp" });
    expect(said()).toEqual(["Delete t1?", "Delete t2?"]);
    await x.tick(DAY);
    expect(x.s.morning.at(-1)).toMatch(/1 waiting for you\.\n- t2 "Card 2": Delete t2\?/); expect(x.s.morning.at(-1)).not.toContain("Delete t1?");
    expect(said()).toEqual(["Delete t1?", "Delete t2?"]);
    expect(readFileSync(x.run()!.report!, "utf-8")).toMatch(/Delete t1\?[^]*Delete t2\?/);
    // The page's last run is as it stands now.
    expect(history(x).last!.goals[0].waits.map((w) => w.says)).toEqual(["Delete t2?"]);
    expect(history(x).last!.goals[0].check).toEqual({ verdict: "partly", text: "half" });
    await x.on(); await x.until(() => x.run()!.startedAt !== first, "the next run");
    expect(one(x, first).goals[0].waits.map((w) => w.says)).toEqual(["Delete t1?", "Delete t2?"]);
  });
  it("are not changed by what happens to the cards and the goal of an ended run: moved, reopened, dropped, new, out of the run", async () => {
    const x = setup({ sessions: 4 });
    await x.goals("t1 t2 t3 t4"); await x.on(); for (const id of ["t1", "t2", "t3", "t4"]) await x.up(id);
    for (const id of ["t2", "t3", "t4"]) await x.act({ type: "report.ask", id, question: `Delete ${id}?`, mustWait: true }, x.cap(id));
    await x.report("t1"); await x.until(() => x.card("t1").stage === "done", "t1 done"); await ended(x); const first = x.run()!.startedAt;
    await x.act({ type: "goal.check", id: "g1", verdict: "partly", text: "half" }, { role: "commander", via: "mcp" });
    const { at: _at, ...was } = JSON.parse(readFileSync(join(kept(x), `${first}.json`), "utf-8")) as PlannerRunReport;
    expect(was.goals).toMatchObject([{ id: "g1", done: [{ id: "t1" }], waits: [{ id: "t2" }, { id: "t3" }, { id: "t4" }], check: { verdict: "partly" } }]);

    await x.act({ type: "mode.set", mode: "manual" }); await x.act({ type: "goal.create", text: "Another", horizon: "week" });
    await x.act({ type: "task.link", id: "t2", goal: "g2" }); await x.act({ type: "task.drop", id: "t3" }); await x.act({ type: "task.reopen", id: "t1" });
    await x.act({ type: "task.create", title: "Later", goal: "g1", step: "1", difficulty: "hard", why: "x" });
    expect(ids(history(x).last!)).toEqual(["g1"]); // the page's last run: its own goal, with what waits now
    expect(history(x).last!.goals[0]).toMatchObject({ done: [{ id: "t1" }], waits: [{ id: "t2" }, { id: "t4" }], rest: [], check: { verdict: "partly" } });
    await x.act({ type: "goal.exclude", id: "g1" }); await x.tick(DAY);
    await goal(x, "g3", "t6"); await x.on(); await x.until(() => x.run()!.startedAt !== first, "the next run");
    const { at: _then, ...is } = one(x, first);
    expect(is).toEqual(was);
    expect(readFileSync(was.run.report!, "utf-8")).toMatch(/### Done\n\n- t1[^]*Delete t2\?[^]*Delete t3\?[^]*Delete t4\?[^]*partly: half/);
  });
  it("do not say of a card that it is done and not done", async () => {
    const x = setup();
    await x.goals("t1 t2"); await x.on(); await x.up("t1"); await x.up("t2");
    await x.act({ type: "report.ask", id: "t2", question: "May I?", mustWait: true }, x.cap("t2")); await x.report("t1"); await x.until(() => x.card("t1").stage === "done", "t1 done"); await ended(x);
    expect(history(x).last!.goals[0].live!.says).toBe("Not made: it comes when all cards are done. Not done: t2");
    await x.act({ type: "mode.set", mode: "manual" }); await x.act({ type: "task.done", id: "t2", noWorkflow: true });
    expect(history(x).last!.goals[0]).toMatchObject({ done: [{ id: "t1" }, { id: "t2" }], waits: [], live: { says: "Not made" } });
  });
  it("follow the live check of the goal that was at work when the mode was turned down", async () => {
    const x = setup(); x.s.playLive = false;
    await x.goals("t1"); await x.on(); await done(x, "t1"); await x.until(() => x.s.live.length > 0, "the live check"); const id = x.s.live[0]; await x.up(id, false);
    await x.act({ type: "mode.set", mode: "manual" }); await ended(x);
    const last = () => history(x).last!.goals[0], file = () => readFileSync(x.run()!.report!, "utf-8");
    expect(last()).toMatchObject({ waits: [], live: { id, says: "Not made yet: at work" } });
    await x.act({ type: "report.ask", id, question: "Which port?" }, x.cap(id));
    expect(last()).toMatchObject({ waits: [{ id, says: "Which port?" }], live: { says: "Not made yet: Which port?" } });
    await x.act({ type: "task.answer", id, text: "7878" }); const evidence = join(x.dir, "seen"); mkdirSync(evidence); writeFileSync(join(evidence, "review.html"), "<p>seen</p>");
    await x.act({ type: "report.finished", id, note: "every line holds", liveCheck: evidence, liveResult: "holds" }, x.cap(id));
    expect(last()).toMatchObject({ waits: [{ id }], live: { id, says: "every line holds", evidence } });
    await x.act({ type: "goal.check", id: "g1", verdict: "met", text: "all" }, { role: "commander", via: "mcp" });
    expect(file()).toMatch(/every line holds[^]*met: all/); // the file has the result, and not that it waits now
    expect(file()).not.toContain("Waiting for you");
  });
  it("get a corrected verdict in the run that asked for it, not in an older one", async () => {
    const { x, first } = await twoRuns(); const second = x.run()!.startedAt;
    const file = join(kept(x), `${first}.json`), old = JSON.parse(readFileSync(file, "utf-8")); old.goals = [{ ...old.goals[0], id: "g2" }]; writeFileSync(file, JSON.stringify(old)); // it asked about g2 too, in vain
    const say = (verdict: string) => x.act({ type: "goal.check", id: "g2", verdict, text: "x" }, { role: "commander", via: "mcp" });
    await say("partly"); await x.tick(3_600_000); await goal(x, "g3", "t5"); await x.until(() => x.run()!.startedAt !== second, "the next run");
    await say("met");
    expect([first, second].map((at) => one(x, at).goals[0].check?.verdict)).toEqual([undefined, "met"]);
  });
  it("get the verdict they asked for, also when it comes after the next run began", async () => {
    const { x, first } = await twoRuns();
    const checks = () => [first, x.run()!.startedAt].map((at) => one(x, at).goals[0].check?.verdict);
    expect(checks()).toEqual([undefined, undefined]);
    await x.act({ type: "goal.check", id: "g1", verdict: "met", text: "all there" }, { role: "commander", via: "mcp" });
    expect(checks()).toEqual(["met", undefined]);
    expect(readFileSync(one(x, first).run.report!, "utf-8")).toContain("met: all there");
    await x.act({ type: "goal.check", id: "g2", verdict: "partly", text: "half" }, { role: "commander", via: "mcp" });
    expect(checks()).toEqual(["met", "partly"]);
  });
  it("are kept also when their file cannot be written", async () => {
    const x = setup(); mkdirSync(join(x.dir, "docs/alpha"), { recursive: true }); writeFileSync(join(x.dir, "docs/alpha/runs"), "in the way");
    await x.goals("t1"); await x.on(); await done(x, "t1"); await ended(x);
    expect(readdirSync(kept(x))).toEqual([`${x.run()!.startedAt}.json`]);
    expect(x.s.operator.join("\n")).toMatch(/1 done[^]*Report: its file could not be written/);
  });
  it("keep a goal that was taken out of the run after it ended", async () => {
    const x = setup({ sessions: 1 });
    await x.goals("t1", "t2"); await x.on(); await x.up("t1");
    await x.act({ type: "mode.set", mode: "manual" }); await ended(x); const first = x.run()!.startedAt;
    expect(ids(history(x).last!)).toEqual(["g1", "g2"]); // the run did not come to g2
    await x.act({ type: "goal.exclude", id: "g2" });
    expect(ids(history(x).last!)).toEqual(["g1", "g2"]);
    await x.on(); await x.until(() => x.run()!.startedAt !== first, "the next run");
    expect(ids(one(x, first))).toEqual(["g1", "g2"]); expect(ids(history(x).last!)).toEqual(["g1"]);
  });
  it("have a file each, also when two began in the same minute", () => {
    const docs = mkdtempSync(join(tmpdir(), "reports-")), minute = WED - (WED % 60_000);
    const write = (startedAt: number, pause: string, report?: string) => writeRunReport(docs, reportData({ run: { scope: SCOPE, project: "alpha", startedAt, ...(report ? { report } : {}) }, now: minute, goals: [], tasks: [], waiting: () => undefined,
      events: [{ seq: 1, at: startedAt, project: "alpha", kind: "run.paused", text: pause, by: { role: "daemon", via: "automatic" } }] }));
    const a = write(minute + 5000, "the first"), b = write(minute + 40_000, "the second");
    expect(b).toBe(a.replace(".md", "-40.md"));
    expect(write(minute + 5000, "the first again", a)).toBe(a); expect(write(minute + 40_000, "the second again", b)).toBe(b);
    expect(readFileSync(a, "utf-8")).toContain("the first again"); expect(readFileSync(b, "utf-8")).toContain("the second again");
    expect(readdirSync(join(docs, "alpha/runs"))).toHaveLength(2);
  });
  it("name every card their report shows, for the search: the live check of the goal and a crew's card too", async () => {
    const x = setup();
    await x.goals("t1"); await x.on(); await x.up("t1");
    const crew = (await x.act({ type: "task.create", title: "A crew's part", parent: "t1", step: "1" }, x.cap("t1"))).task!.id;
    await x.act({ type: "report.decided", id: crew, choice: "The colour.", picked: "blue", why: "best" }, { role: "crew", via: "mcp", task: crew });
    await x.report("t1"); await ended(x);
    const live = x.s.live[0], cards = history(x).runs[0].cards.map((c) => c.id);
    expect(history(x).last!.goals[0].live?.id).toBe(live);
    expect([...cards].sort()).toEqual(["t1", crew, live].sort());
  });
  it("are there for 30 days", async () => {
    const { x, first } = await twoRuns();
    const file = join(kept(x), `${first}.json`), r = JSON.parse(readFileSync(file, "utf-8"));
    const put = (days: number) => { const at = x.s.now - days * DAY; writeFileSync(join(kept(x), `${at}.json`), JSON.stringify({ ...r, run: { ...r.run, startedAt: at } })); return at; };
    const old = put(31), recent = put(29);
    expect(history(x).runs.map((l) => l.run.startedAt)).toEqual([x.run()!.startedAt, first, recent]);
    await x.act({ type: "goal.check", id: "g2", verdict: "met", text: "all there" }, { role: "commander", via: "mcp" });
    expect(readdirSync(kept(x))).toContain(`${recent}.json`); expect(readdirSync(kept(x))).not.toContain(`${old}.json`);
    expect(one(x, old)).toEqual({ run: null });
    expect(history(x).last!.goals[0].check).toEqual({ verdict: "met", text: "all there" });
  });
  it("one that is damaged does not hide the others", async () => {
    const { x, first } = await twoRuns();
    writeFileSync(join(kept(x), `${first}.json`), "{ torn");
    expect(history(x).runs.map((r) => ids(r))).toEqual([["g2"]]);
    expect(one(x, first)).toEqual({ run: null });
  });
});

describe("the runs from before reports were kept", () => {
  it("are put together from the log once, each with its own goals, and say so", async () => {
    const { x, first } = await twoRuns();
    const second = x.run()!.startedAt;
    await x.tick(3_600_000); await goal(x, "g3", "t5"); await x.up("t5");
    rmSync(kept(x), { recursive: true });
    const { last, runs } = history(x);
    expect(runs.map(ids)).toEqual([["g3"], ["g2"], ["g1"]]); expect(ids(last!)).toEqual(["g3"]);
    const old = one(x, runs[2].run.startedAt);
    expect(Math.abs(old.run.startedAt - first)).toBeLessThan(1000); expect(Math.abs(runs[1].run.startedAt - second)).toBeLessThan(1000);
    expect(old).toMatchObject({ rebuilt: true, goals: [{ id: "g1", waits: [], rest: [] }] });
    expect(old.goals[0].done.map((d) => d.id)).toEqual(["t1"]); expect(old.goals[0].live?.id).toBe("t2");
    expect(old.run.endedAt).toBeLessThan(second);
    // Only once: what is gone stays gone.
    for (const f of readdirSync(kept(x))) rmSync(join(kept(x), f));
    expect(history(x).runs.map(ids)).toEqual([["g3"]]);
  });
  it("of these, the last one, over before too: its file stays as it was written then, and cards made since are not in it", async () => {
    const x = setup();
    await x.goals("t1 t2"); await x.on(); for (const id of ["t1", "t2"]) { await x.up(id); await x.act({ type: "report.ask", id, question: `Delete ${id}?`, mustWait: true }, x.cap(id)); }
    await ended(x); const text = readFileSync(x.run()!.report!, "utf-8"); expect(text).toContain("Delete t1?");
    rmSync(kept(x), { recursive: true }); // as an older version leaves it
    await x.act({ type: "mode.set", mode: "manual" }); await x.act({ type: "task.answer", id: "t1", text: "yes" }); await x.act({ type: "task.create", title: "Later", goal: "g1", step: "1", difficulty: "hard", why: "x" });
    await x.act({ type: "goal.check", id: "g1", verdict: "partly", text: "half" }, { role: "commander", via: "mcp" });
    expect(readFileSync(x.run()!.report!, "utf-8")).toBe(text);
    const { last } = history(x);
    expect(last).toMatchObject({ rebuilt: true, goals: [{ id: "g1", waits: [{ id: "t2" }], rest: [{ id: "t1" }], check: { verdict: "partly" } }] });
    expect(last!.goals[0].rest).toHaveLength(1);
  });
  it("on a machine that had no run there is nothing, and nothing is written", async () => {
    const x = setup(); await x.goals("t1"); await x.tick();
    expect(history(x)).toEqual({ last: null, runs: [] });
    expect(() => readdirSync(join(x.dir, "state/_planner/_runs"))).toThrow();
    mkdirSync(join(x.dir, "state/_planner/_runs"), { recursive: true });
    expect(x.w.planner.runReport("project:other", 5)).toEqual({ run: null });
  });
});
