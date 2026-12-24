import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import type { PrFacts } from "../finish-check.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import { statusText } from "../status-text.js";
import { crewRecord, OP, WED } from "./helpers.js";

/** A daemon's planner on a real repo with a worktree per task; steps are real commands. Only sessions and GitHub are played. */
function setup(steps?: string) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "done-")));
  const root = join(dir, "p");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  mkdirSync(root);
  git(root, "init", "-q", "-b", "develop"); git(root, "commit", "-q", "--allow-empty", "-m", "init");
  const file = join(dir, "docs/alpha/done.yaml");
  const workflow = (y: string) => { mkdirSync(join(dir, "docs/alpha"), { recursive: true }); writeFileSync(file, y); };
  if (steps) workflow(steps);
  const s = { now: WED, calls: [] as string[], operator: [] as string[], commander: [] as string[], activity: {} as Record<string, SessionActivity["activity"]>, at: {} as Record<string, number>, crews: {} as Record<string, TaskRecord>, pr: undefined as PrFacts | undefined };
  const host = {
    start: async () => {}, close: async () => {}, pick: async () => {}, notice: async () => {}, showTab: async () => {}, options: async () => [], sessions: () => [],
    resume: async (p: string, t: string, m?: string) => { s.calls.push(`resume ${t}: ${m ?? ""}`); s.activity[taskPaneKey(p, t)] = "busy"; },
    deliver: async (_p: string, t: string, _f: string, m: string) => { s.calls.push(`deliver ${t}: ${m}`); },
    end: async (p: string, t: string) => { s.calls.push(`end ${t}`); s.activity[taskPaneKey(p, t)] = "ended"; return "Closed"; },
    prState: async () => s.pr?.state, prOf: async () => (s.pr ? { url: s.pr.url, state: s.pr.state } : undefined), prFacts: async () => s.pr,
  } as unknown as PlannerHost;
  const config = { projects: { alpha: { path: root, captainName: "c", commander: true } }, defaults: {} } as unknown as SquadrantConfig;
  const make = () => createPlanner({
    stateRoot: join(dir, "state"), docsRoot: join(dir, "docs"), config: () => config, now: () => s.now, log: () => {}, crew: (_p, id) => s.crews[id],
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.at[k] ?? s.now } : undefined),
    bind: () => {}, host: () => host, intoRole: () => {}, toCommander: async (_p, t) => { s.commander.push(t); }, toOperator: (_p, _i, t) => { s.operator.push(t); }, morning: () => {}, crewTier: () => "alert_only",
  });
  const w = { planner: make() };
  const act = async (a: object, by: object = OP) => { s.now += 1000; return w.planner.door("alpha", a, by); };
  const card = (id = "t1") => w.planner.board().tasks.find((t) => t.id === id)!;
  const tick = async (ms = 1000) => { s.now += ms; w.planner.tick(); await new Promise((r) => setTimeout(r, 5)); };
  /** Tick until it is so; commands take real time. */
  const until = async (ok: () => boolean) => { for (let i = 0; i < 600; i++) { if (ok()) return; await tick(); } throw new Error(`did not happen; ${JSON.stringify(card().finishing)}`); };
  const cap = (id = "t1") => ({ role: "captain", via: "mcp", task: id });
  /** A captain with a commit in a worktree of its own. */
  const work = async (id = "t1", title = "Fix it") => {
    await act({ type: "task.create", title, difficulty: "hard", why: "x", start: true });
    const wt = join(dir, id);
    git(root, "worktree", "add", "-q", "-b", `crew/${id}`, wt);
    writeFileSync(join(wt, "f"), id); git(wt, "add", "-A"); git(wt, "commit", "-qm", "work");
    w.planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: `s-${id}`, cwd: wt });
    s.activity[taskPaneKey("alpha", id)] = "idle";
    w.planner.prompted("alpha", { task: id, text: "📨 daemon → side.open" });
    await act({ type: "task.move", id, to: "progress" }).catch(() => {});
    return wt;
  };
  const prText = join(dir, "pr.md"); writeFileSync(prText, `feat: "it" $(touch ${join(dir, "bad")})\n\nWhy.\n`);
  const report = (id = "t1", more: object = {}) => act({ type: "report.finished", id, note: "all there", noLiveCheck: "a test", prText, ...more }, cap(id));
  const events = (id = "t1") => w.planner.events("alpha", { task: id }).map((e) => `${e.kind}: ${e.text}`);
  return { dir, root, git, file, workflow, s, w, make, act, card, tick, until, cap, work, report, events, prText };
}
const HANG = "steps:\n  - name: Wait\n    run: sleep 30\n";

describe("a finished report", () => {
  it("is refused with everything that is missing, and the card stays at work", async () => {
    const x = setup(HANG); const wt = await x.work();
    writeFileSync(join(wt, "new"), "x");
    await expect(x.act({ type: "report.finished", id: "t1", note: "n" }, x.cap())).rejects.toThrow(/not committed[^]*No live check[^]*No text for the pull request/);
    expect(x.card().finished).toBeUndefined();
    expect(x.card().column).not.toBe("waiting");
  });
  it("keeps what was found, and its own copy of the pull request text", async () => {
    const x = setup(HANG); const wt = await x.work();
    await x.report();
    expect(x.card()).toMatchObject({ column: "waiting", finished: { check: { code: true, cwd: wt, branch: "crew/t1", noLiveCheck: "a test", prText: join(x.dir, "docs/alpha/tasks/t1/pr.md") } } });
  });
  it("needs no pull request text where Done runs nothing", async () => {
    const x = setup("workflow: ignore\n"); await x.work();
    await x.act({ type: "report.finished", id: "t1", note: "n", noLiveCheck: "docs" }, x.cap());
    expect(x.card().finished?.check?.code).toBe(true);
  });
  it("of a crew is checked before its signal, and the check counts for the signal", async () => {
    const x = setup(HANG); const wt = await x.work("t1");
    x.w.planner.holder("alpha", "t1", { role: "crew", name: "t1", crewTaskId: "c1", agent: "claude", cwd: wt });
    x.s.crews.c1 = crewRecord("c1", "review");
    await expect(x.w.planner.checkCrew("alpha", "c1", {})).rejects.toThrow("No live check");
    expect(await x.w.planner.checkCrew("alpha", "c1", { noLiveCheck: "why", prText: x.prText })).toEqual({ checked: true });
    x.w.planner.onCrewEvent(x.s.crews.c1, { type: "task.review", id: "c1", message: "ready" });
    expect(x.card()).toMatchObject({ column: "waiting", finished: { note: "ready", check: { noLiveCheck: "why" } } });
    expect(await x.w.planner.checkCrew("alpha", "nobody", {})).toEqual({ checked: false });
  });
});

describe("Done", () => {
  it("runs the steps in order, stands in Done meanwhile, and is done only after the last one", async () => {
    const x = setup(`steps:
  - name: One
    run: while [ ! -f "$GO" ]; do sleep 0.02; done; echo "$SQUADRANT_TASK $SQUADRANT_BRANCH $SQUADRANT_BASE" >> ../log
  - name: Two
    run: printf '%s|%s|%s' "$SQUADRANT_PR_TITLE" "$(cat "$SQUADRANT_PR_BODY")" "$SQUADRANT_SHA" >> ../log
`.replace("$GO", "../go"));
    const wt = await x.work(); await x.report();
    expect(x.w.planner.board().projects[0].workflow).toEqual(["One", "Two"]);
    expect((await x.act({ type: "task.done", id: "t1" })).message).toContain("Not done yet");
    await x.until(() => x.card().finishing?.steps[0].state === "running");
    expect(x.card()).toMatchObject({ column: "done", stage: "progress", finishing: { steps: [{ state: "running" }, { state: "waiting" }] } });
    expect(x.card().waiting).toBeUndefined();
    expect(statusText(x.w.planner.board())).toContain("finishing Done: One (1 of 2)");
    expect(statusText(x.w.planner.board())).not.toContain("Done today");
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("runs already");
    writeFileSync(join(x.dir, "go"), "");
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "log"), "utf-8")).toBe(`t1 crew/t1 develop\nfeat: "it" $(touch ${join(x.dir, "bad")})|Why.|${x.git(wt, "rev-parse", "HEAD")}`);
    expect(existsSync(join(x.dir, "bad"))).toBe(false);
    expect(x.card().finishing).toBeUndefined();
    expect(x.s.operator.filter((m) => m.includes("is done: One, Two."))).toHaveLength(1);
    await x.until(() => x.s.calls.includes("end t1"));
  });
  it("shows the step that failed, and Try again goes on from it", async () => {
    const x = setup("steps:\n  - name: One\n    run: echo x >> ../one\n  - name: CI\n    run: test -f ../green || { echo red; exit 1; }\n");
    await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1", keepSessions: true });
    await x.until(() => x.card().waiting?.kind === "workflow");
    expect(x.card()).toMatchObject({ column: "waiting", stage: "progress", waiting: { text: "CI: exit 1: red" } });
    await x.tick();
    expect(x.s.operator.at(-1)).toContain("could not finish Done: CI: exit 1: red");
    writeFileSync(join(x.dir, "green"), "");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "one"), "utf-8")).toBe("x\n");
    expect(x.card().sessionKept).toBe(true);
  });
  it("is held back without a check, unless the workflow is left out", async () => {
    const x = setup(HANG); await x.work();
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("is not reported finished");
    x.w.planner.act("alpha", { type: "report.finished", id: "t1", note: "old" }, x.cap());
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("without a check");
    await x.act({ type: "task.done", id: "t1", noWorkflow: true });
    expect(x.card().stage).toBe("done");
  });
  it.each([["no file", undefined], ["ignore", "workflow: ignore\n"]])("only marks the task done with %s", async (_n, y) => {
    const x = setup(y); await x.work();
    await x.act({ type: "task.done", id: "t1" });
    expect(x.card()).toMatchObject({ stage: "done", column: "done" });
  });
  it("runs nothing for work without code, or a branch that is merged as it was checked", async () => {
    const x = setup(HANG);
    await x.act({ type: "task.create", title: "Read", difficulty: "hard", why: "x", start: true });
    x.w.planner.holder("alpha", "t1", { role: "captain", name: "t1", side: "t1", agent: "claude", cwd: x.root });
    expect((await x.act({ type: "report.finished", id: "t1", note: "n" }, x.cap())).message).toContain("counts as work without code");
    await x.act({ type: "task.done", id: "t1" });
    expect(x.card().stage).toBe("done");
    await x.work("t2");
    await x.report("t2");
    x.s.pr = { url: "https://github.com/x/y/pull/2", state: "merged", head: x.card("t2").finished!.check!.sha!, ci: "none" };
    await x.act({ type: "task.done", id: "t2" });
    await x.until(() => x.card("t2").stage === "done");
    expect(x.card("t2").pr).toMatchObject({ number: 2, state: "merged" });
    expect(x.events("t2").join()).toContain("nothing to run");
  });
  it("runs for new work on a task whose earlier pull request was merged, and shows the new one", async () => {
    const x = setup("steps:\n  - run: echo \"$SQUADRANT_PR\" > ../ran\n"); const wt = await x.work();
    await x.act({ type: "task.attach", id: "t1", url: "https://github.com/x/y/pull/1" });
    x.s.pr = { url: "https://github.com/x/y/pull/1", state: "merged", head: "older", ci: "none" };
    await x.w.planner.checkPrs();
    x.git(wt, "commit", "-q", "--allow-empty", "-m", "more"); await x.report();
    x.s.pr = { url: "https://github.com/x/y/pull/3", state: "open", head: x.git(wt, "rev-parse", "HEAD"), ci: "green" };
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "ran"), "utf-8")).toBe("https://github.com/x/y/pull/3\n");
    expect(x.card().pr).toMatchObject({ number: 3, state: "open" });
  });
  it("never gives a task's own title to a command", async () => {
    const x = setup("workflow: ignore\n"); await x.work("t1", "Private words");
    await x.act({ type: "report.finished", id: "t1", note: "n", noLiveCheck: "x" }, x.cap());
    x.workflow("steps:\n  - run: echo \"[$SQUADRANT_PR_TITLE]\" > ../title\n");
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().waiting?.kind === "workflow");
    expect(x.card().waiting!.text).toContain("no text for one");
    x.s.pr = { url: "https://github.com/x/y/pull/3", state: "open", head: "", ci: "green" };
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "title"), "utf-8")).toBe("[]\n");
  });
  it("Try again reads what is left from the file again", async () => {
    const x = setup("steps:\n  - name: One\n    run: echo 1 >> ../log\n  - name: Two\n    run: exti 0\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().waiting?.kind === "workflow");
    x.workflow("steps:\n  - name: One\n    run: echo 1 >> ../log\n  - name: Two\n    run: echo 2 >> ../log\n  - name: Three\n    run: echo 3 >> ../log\n");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "log"), "utf-8")).toBe("1\n2\n3\n");
  });
  it("Try again never runs a step that was taken out of the file", async () => {
    const stopped = async () => { const x = setup("steps:\n  - name: One\n    run: 'true'\n  - name: Merge\n    run: echo merge >> ../log; exit 1\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" }); await x.until(() => x.card().waiting?.kind === "workflow"); return x; };
    const x = await stopped();
    x.workflow("workflow: ignore\n");
    await expect(x.act({ type: "task.retry", id: "t1" })).rejects.toThrow("no Done steps any more");
    x.workflow("steps:\n  - name: Other\n    run: 'true'\n");
    await expect(x.act({ type: "task.retry", id: "t1" })).rejects.toThrow("not the first ones in done.yaml any more");
    x.workflow("steps:\n  - name: One\n    run: 'true'\n");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "log"), "utf-8")).toBe("merge\n");
  });
  it("on a card that gave up starts clean", async () => {
    const x = setup(HANG); await x.work(); await x.report();
    await x.act({ type: "report.gave-up", id: "t1", reason: "tired" }, x.cap());
    await x.act({ type: "task.done", id: "t1" });
    expect(x.card()).toMatchObject({ column: "done" }); expect(x.card().waiting).toBeUndefined();
    await x.act({ type: "task.drop", id: "t1" });
  });
  it("going on after a stop needs the operator's word, as Done does", async () => {
    const x = setup("steps:\n  - name: One\n    run: test -f ../ok\n"); await x.work(); await x.report();
    x.s.now += 1000; x.w.planner.prompted("alpha", { task: "t1", text: "done" });
    await x.act({ type: "task.done", id: "t1" }, x.cap());
    await x.until(() => x.card().waiting?.kind === "workflow");
    for (const type of ["task.retry", "task.done"]) await expect(x.act({ type, id: "t1" }, x.cap())).rejects.toThrow("has not typed in this tab since");
    await expect(x.act({ type: "task.retry", id: "t1" }, { role: "commander", via: "mcp" })).rejects.toThrow("operator's decision");
    writeFileSync(join(x.dir, "ok"), "");
    x.s.now += 1000; x.w.planner.prompted("alpha", { task: "t1", text: "try again" });
    await x.act({ type: "task.retry", id: "t1" }, x.cap());
    await x.until(() => x.card().stage === "done");
  });
  it("names the child tasks that stay open", async () => {
    const x = setup(HANG); await x.work(); await x.act({ type: "task.create", title: "Kid", parent: "t1" }, x.cap()); await x.report();
    expect((await x.act({ type: "task.done", id: "t1" })).message).toContain("Still open: t2 Kid.");
    await x.act({ type: "task.drop", id: "t1" });
  });
  it("a daemon that stops ends its command", async () => {
    const x = setup("steps:\n  - run: touch ../started; sleep 1; touch ../late\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.until(() => existsSync(join(x.dir, "started")));
    x.w.planner.stop();
    await new Promise((r) => setTimeout(r, 1300));
    expect(existsSync(join(x.dir, "late"))).toBe(false);
    expect(x.card().finishing!.steps[0].state).toBe("running"); // the next start says what happened
  });
  it("stops with the reason when the file is bad, before anything changes", async () => {
    const x = setup(HANG); await x.work(); await x.report();
    x.workflow("steps: 3\n");
    await expect(x.act({ type: "task.done", id: "t1" })).rejects.toThrow("'steps:' must be a list");
    expect(x.card()).toMatchObject({ column: "waiting", waiting: { kind: "finished" } });
    expect(x.w.planner.board().projects[0].workflowError).toContain("done.yaml");
  });
  it("does not start when there are commits nobody checked", async () => {
    const x = setup("steps:\n  - run: touch ../ran\n"); const wt = await x.work(); await x.report();
    x.git(wt, "commit", "-q", "--allow-empty", "-m", "more");
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().waiting?.kind === "workflow");
    expect(x.card().waiting!.text).toContain("other commits than the checked one");
    expect(existsSync(join(x.dir, "ran"))).toBe(false);
  });
  it.each([
    ["redo", { type: "task.redo", id: "t1" }, "progress"], ["drop", { type: "task.drop", id: "t1" }, "dropped"],
    ["the backlog", { type: "task.move", id: "t1", to: "backlog" }, "backlog"], ["done without the workflow", { type: "task.done", id: "t1", noWorkflow: true }, "done"],
  ])("a running command ends with %s", async (_n, a, stage) => {
    const x = setup("steps:\n  - run: touch ../started; sleep 1; touch ../late\n"); await x.work(); await x.report();
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => existsSync(join(x.dir, "started")));
    await x.act(a);
    await new Promise((r) => setTimeout(r, 1300));
    await x.tick();
    expect(existsSync(join(x.dir, "late"))).toBe(false);
    expect(x.card()).toMatchObject({ stage }); expect(x.card().finishing).toBeUndefined();
  });
  it("undoing a drop brings the finished work back, not the run", async () => {
    const x = setup(HANG); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.act({ type: "task.drop", id: "t1" }); await x.act({ type: "task.undo-drop", id: "t1" });
    expect(x.card()).toMatchObject({ waiting: { kind: "finished" } }); expect(x.card().finishing).toBeUndefined();
    await x.act({ type: "task.drop", id: "t1" });
  });
  it("a command that ran when the daemon stopped is failed, and can go on", async () => {
    const x = setup("steps:\n  - name: One\n    run: test -f ../again || sleep 30\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.tick();
    await x.until(() => !!x.card().finishing?.steps[0].proc);
    const { pid } = x.card().finishing!.steps[0].proc!;
    x.w.planner = x.make(); x.w.planner.boot();
    await new Promise((r) => setTimeout(r, 200));
    expect(() => process.kill(pid, 0)).toThrow();
    expect(x.card().waiting).toMatchObject({ kind: "workflow", text: "One: the daemon stopped while it ran" });
    writeFileSync(join(x.dir, "again"), "");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.card().stage === "done");
  });
  it("finished again after a failed step is a new report", async () => {
    const x = setup("steps:\n  - run: exit 1\n"); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().waiting?.kind === "workflow");
    await x.report();
    expect(x.card()).toMatchObject({ waiting: { kind: "finished" } }); expect(x.card().finishing).toBeUndefined();
  });
});

describe("a step for the session", () => {
  const ASK = "steps:\n  - name: Ask\n    session: Ask for a review.\n    check: test -f ../asked\n";
  const begin = async () => {
    const x = setup(ASK); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.s.calls.some((c) => c.startsWith("deliver t1") && c.includes("Ask for a review.")));
    return x;
  };
  it("is told once, and its result is proven", async () => {
    const x = await begin();
    await x.tick(); await x.tick();
    expect(x.s.calls.filter((c) => c.includes("Ask for a review."))).toHaveLength(1);
    expect(x.card().column).toBe("done");
    await expect(x.report()).rejects.toThrow("report.step-done");
    await x.act({ type: "report.step-done", id: "t1", note: "asked" }, x.cap());
    await x.until(() => x.card().waiting?.kind === "workflow");
    expect(x.card().waiting!.text).toContain("Ask: exit 1");
    writeFileSync(join(x.dir, "asked"), "");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.s.calls.filter((c) => c.includes("Ask for a review.")).length === 2);
    expect(x.s.calls.at(-1)).toContain("tried before and failed: exit 1");
    await x.act({ type: "report.step-done", id: "t1", note: "asked" }, x.cap());
    await x.until(() => x.card().stage === "done");
  });
  it("that merges does not skip what comes after it", async () => {
    const x = setup(`${ASK}  - name: Deploy\n    run: echo "$SQUADRANT_PR" > ../deployed\n`); await x.work(); await x.report(); await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.s.calls.some((c) => c.includes("Ask for a review.")));
    x.s.pr = { url: "https://github.com/x/y/pull/5", state: "merged", head: x.card().finished!.check!.sha!, ci: "none" };
    writeFileSync(join(x.dir, "asked"), "");
    await x.act({ type: "report.step-done", id: "t1", note: "merged" }, x.cap());
    await x.until(() => x.card().stage === "done");
    expect(readFileSync(join(x.dir, "deployed"), "utf-8")).toBe("https://github.com/x/y/pull/5\n");
  });
  it("that was corrected reaches the session without the old one", async () => {
    const x = setup(ASK); await x.work(); await x.report();
    x.s.activity[taskPaneKey("alpha", "t1")] = "starting";
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().messages.some((m) => m.kind === "step"));
    await x.act({ type: "report.step-failed", id: "t1", reason: "wrong person" }, x.cap());
    x.workflow(ASK.replace("Ask for a review.", "Ask someone else."));
    await x.act({ type: "task.retry", id: "t1" });
    x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    await x.until(() => x.s.calls.some((c) => c.includes("Ask someone else.")));
    for (let i = 0; i < 12; i++) await x.tick(3000);
    expect(x.s.calls.filter((c) => c.includes("Ask for a review."))).toEqual([]);
  });
  it("may ask the operator, and goes on after the answer", async () => {
    const x = await begin();
    await x.act({ type: "report.ask", id: "t1", question: "Send this?" }, x.cap());
    expect(x.card()).toMatchObject({ column: "waiting", waiting: { kind: "question", text: "Send this?" } });
    x.s.now += 1000; x.w.planner.prompted("alpha", { task: "t1", text: "yes" });
    expect(x.card()).toMatchObject({ column: "done", finishing: { steps: [{ state: "running" }] } });
  });
  it("fails when the session says so, or ends its turn without a word", async () => {
    const x = await begin();
    await x.act({ type: "report.step-failed", id: "t1", reason: "no reviewer" }, x.cap());
    expect(x.card().waiting).toMatchObject({ kind: "workflow", text: "Ask: no reviewer" });
    const y = await begin();
    y.s.at[taskPaneKey("alpha", "t1")] = y.s.now + 5000;
    await y.tick(30_000);
    expect(y.card().waiting).toBeUndefined();
    await y.tick(60_000);
    expect(y.card().waiting!.text).toContain("without reporting the step");
  });
  it("never reaches the session once Done is off", async () => {
    for (const off of [[{ type: "task.redo", id: "t1" }], [{ type: "task.drop", id: "t1" }, { type: "task.undo-drop", id: "t1" }], [{ type: "task.move", id: "t1", to: "backlog" }, { type: "task.start", id: "t1", as: "captain" }]]) {
      const x = setup(ASK); await x.work(); await x.report();
      x.s.activity[taskPaneKey("alpha", "t1")] = "starting"; // it cannot be told yet
      await x.act({ type: "task.done", id: "t1" });
      await x.until(() => x.card().messages.some((m) => m.kind === "step"));
      for (const a of off) await x.act(a);
      x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
      await x.act({ type: "task.resume", id: "t1" }).catch(() => {});
      for (let i = 0; i < 12; i++) await x.tick(3000);
      expect(x.s.calls.filter((c) => c.includes("Ask for a review."))).toEqual([]);
    }
  });
  it("does not start on work nobody checked, and nothing after it runs on another branch", async () => {
    const x = setup(`${ASK}  - run: touch ../ran\n`); const wt = await x.work(); await x.report();
    writeFileSync(join(wt, "new"), "x");
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.card().waiting?.kind === "workflow");
    expect(x.card().waiting!.text).toContain("not committed");
    x.git(wt, "clean", "-fdq");
    await x.act({ type: "task.retry", id: "t1" });
    await x.until(() => x.s.calls.some((c) => c.includes("Ask for a review.")));
    writeFileSync(join(x.dir, "asked"), ""); x.git(wt, "checkout", "-q", "-b", "elsewhere");
    await x.act({ type: "report.step-done", id: "t1", note: "asked" }, x.cap());
    await x.until(() => x.card().waiting?.kind === "workflow");
    expect(x.card().waiting!.text).toContain("on the branch elsewhere");
    expect(existsSync(join(x.dir, "ran"))).toBe(false);
  });
  it("is off when the session gives up", async () => {
    const x = await begin();
    await expect(x.act({ type: "report.plan-ready", id: "t1", note: "p" }, x.cap())).rejects.toThrow("was marked done");
    await x.act({ type: "report.gave-up", id: "t1", reason: "it breaks" }, x.cap());
    expect(x.card()).toMatchObject({ waiting: { kind: "gave-up" } }); expect(x.card().finishing).toBeUndefined();
  });
  it("reopens a session that is closed", async () => {
    const x = setup(ASK); await x.work(); await x.report();
    x.s.activity[taskPaneKey("alpha", "t1")] = "ended";
    await x.act({ type: "task.done", id: "t1" });
    await x.until(() => x.s.calls.some((c) => c.startsWith("resume t1") && c.includes("Ask for a review.")));
    expect(x.card()).toMatchObject({ column: "done" });
  });
});

it("a report for another task is refused before anything of that task changes", async () => {
  const x = setup(HANG); await x.work("t1"); await x.report("t1"); await x.work("t2");
  const mine = readFileSync(join(x.dir, "docs/alpha/tasks/t1/pr.md"), "utf-8");
  const other = join(x.dir, "other.md"); writeFileSync(other, "someone else's\n");
  await expect(x.act({ type: "report.finished", id: "t1", note: "n", noLiveCheck: "x", prText: other }, x.cap("t2"))).rejects.toThrow("only for the session that holds t1");
  expect(readFileSync(join(x.dir, "docs/alpha/tasks/t1/pr.md"), "utf-8")).toBe(mine);
});

describe("asking about Done", () => {
  it("happens once per project, when the commander is there", async () => {
    const x = setup();
    await x.tick(61_000);
    expect(existsSync(x.file)).toBe(false);
    x.s.activity["captain:alpha"] = "idle";
    await x.tick(61_000); await x.tick(61_000);
    expect(x.s.commander.filter((m) => m.includes("What should happen when you mark a task done"))).toHaveLength(1);
    expect(readFileSync(x.file, "utf-8")).toContain("workflow: ignore");
    expect(readFileSync(join(x.dir, "docs/README.md"), "utf-8")).toContain("## What Done does");
  });
  it("leaves the guide beside the files, also when nobody is asked, and keeps it current", async () => {
    const x = setup(HANG), guide = join(x.dir, "docs/README.md");
    mkdirSync(join(x.dir, "docs"), { recursive: true }); writeFileSync(guide, "an older one");
    await x.tick();
    expect(readFileSync(guide, "utf-8")).toContain("### Test your file");
  });
  it("does not happen where a file is there already", async () => {
    const x = setup(HANG); x.s.activity["captain:alpha"] = "idle";
    await x.tick(61_000);
    expect(x.s.commander).toEqual([]);
  });
});
