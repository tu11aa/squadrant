// t35: automatic mode on a real repo with real steps, tick by tick. Only the sessions, GitHub, the clock and the Mac are played.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { SquadrantConfig, TaskRecord } from "@squadrant/shared";
import type { SessionActivity } from "../../session-activity.js";
import type { PowerState } from "../power.js";
import { createPlanner, taskPaneKey, type PlannerHost } from "../runtime.js";
import { statusText } from "../status-text.js";
import { crewRecord, OP, WED } from "./helpers.js";

const YAML = "base: develop\npre-done:\n  - name: Review\n    run: \"true\"\n    review: true\ndone:\n  - name: Ship\n    run: echo $SQUADRANT_TASK >> ../shipped\n";

function setup(o: { sessions?: number; keepAwake?: boolean } = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "auto-")));
  const root = join(dir, "p");
  const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.invalid", ...a], { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  mkdirSync(root); git(root, "init", "-q", "-b", "develop"); git(root, "commit", "-q", "--allow-empty", "-m", "init");
  const yaml = (y: string) => { mkdirSync(join(dir, "docs/alpha"), { recursive: true }); writeFileSync(join(dir, "docs/alpha/done.yaml"), y); };
  yaml(YAML);
  const s = {
    now: WED, starts: [] as string[], sent: [] as string[], operator: [] as string[], commander: [] as string[], morning: [] as string[], awake: false, battery: { onBattery: false, percent: 80 } as PowerState,
    activity: {} as Record<string, SessionActivity["activity"]>, crews: {} as Record<string, TaskRecord>,
  };
  const host = {
    start: async (_p: string, t: string) => { s.starts.push(t); }, close: async () => {}, pick: async () => {}, notice: async () => {}, showTab: async () => {}, options: async () => [], sessions: () => [],
    resume: async (p: string, t: string) => { s.activity[taskPaneKey(p, t)] = "busy"; }, deliver: async (_p: string, t: string, _f: string, m: string) => { s.sent.push(`${t}: ${m}`); },
    end: async (p: string, t: string) => { s.activity[taskPaneKey(p, t)] = "ended"; return "Closed"; }, prState: async () => undefined, prOf: async () => undefined, prFacts: async () => undefined,
  } as unknown as PlannerHost;
  const config = { projects: { alpha: { path: root, captainName: "c", commander: true } }, defaults: { planner: { automatic: o } } } as unknown as SquadrantConfig;
  const make = () => createPlanner({
    stateRoot: join(dir, "state"), docsRoot: join(dir, "docs"), config: () => config, now: () => s.now, log: () => {}, crew: (_p, id) => s.crews[id],
    activity: (k) => (s.activity[k] ? { paneKey: k, agent: "claude", project: "alpha", role: "task", sessionId: "x", pid: 1, procStart: null, activity: s.activity[k], source: "hook", at: s.now } : undefined),
    bind: () => {}, host: () => host, intoRole: () => {}, toCommander: async (_p, t) => { s.commander.push(t); }, toOperator: (_p, _i, t) => { s.operator.push(t); }, morning: (_p, t) => { s.morning.push(t); }, crewTier: () => "alert_only",
    power: { can: true, keep: (on) => { s.awake = on; }, read: async () => s.battery },
  });
  const w = { planner: make() };
  const act = (a: object, by: object = OP) => { s.now += 1000; return w.planner.door("alpha", a, by); };
  const card = (id: string) => w.planner.board().tasks.find((t) => t.id === id)!;
  const run = () => w.planner.board().runs?.[0];
  const tick = async (ms = 1000) => { s.now += ms; w.planner.tick(); await new Promise((r) => setTimeout(r, 3)); };
  const until = async (ok: () => boolean, what = "it") => { for (let i = 0; i < 400; i++) { if (ok()) return; await tick(); } throw new Error(`${what} did not happen: ${JSON.stringify(w.planner.board().tasks.map((t) => [t.id, t.column, t.waiting, t.parked, t.setup]))}`); };
  const cap = (id: string) => ({ role: "captain", via: "mcp", task: id });
  /** The session squadrant opened comes up in a worktree of its own. */
  const up = async (id: string, code = true) => {
    await until(() => s.starts.includes(id), `the start of ${id}`);
    const wt = join(dir, id);
    git(root, "worktree", "add", "-q", "-b", `crew/${id}`, wt);
    if (code) { writeFileSync(join(wt, id), id); git(wt, "add", "-A"); git(wt, "commit", "-qm", id); }
    w.planner.holder("alpha", id, { role: "captain", name: id, side: id, agent: "claude", sessionId: `s-${id}`, cwd: wt });
    s.activity[taskPaneKey("alpha", id)] = "busy";
    w.planner.prompted("alpha", { task: id, text: "📨 daemon → side.open" });
  };
  const prText = join(dir, "pr.md"); writeFileSync(prText, "feat: it\n\nWhy.\n");
  const report = (id: string) => act({ type: "report.finished", id, note: `built ${id}`, noLiveCheck: "a test", prText }, cap(id));
  const events = () => w.planner.events("alpha");
  /** Goals of cards, by title, each in the run with its go. */
  const goals = async (...plans: string[]) => {
    const n = Math.max(...plans.join(" ").match(/\d+/g)!.map(Number));
    for (let i = 1; i <= n; i++) await act({ type: "task.create", title: `Card ${i}`, difficulty: "hard", why: "x" });
    for (const [i, plan] of plans.entries()) {
      await act({ type: "goal.create", text: `Goal ${i + 1}`, horizon: "week" });
      await act({ type: "goal.order", id: `g${i + 1}`, order: plan });
      await act({ type: "goal.include", id: `g${i + 1}`, go: true });
    }
  };
  const on = () => act({ type: "mode.set", mode: "automatic" });
  return { dir, s, w, make, act, card, run, tick, until, cap, up, report, events, goals, on, yaml };
}

describe("a run", () => {
  it("goes from the go to the report with no word of the operator", async () => {
    const x = setup();
    await x.goals("t1 t2 > t3", "t4"); await x.on();
    await x.up("t1"); await x.up("t2");
    expect(x.run()).toMatchObject({ scope: "project:alpha", project: "alpha", active: "g1" });
    expect(x.s.awake).toBe(true);
    // t1: a plan, a question, a recorded choice
    await x.act({ type: "report.plan-ready", id: "t1", note: "this way", path: "/plan.md" }, x.cap("t1"));
    await x.until(() => x.card("t1").stage === "progress", "the plan accepted");
    expect(x.card("t1").plan?.acceptedAt).toBeGreaterThan(0);
    await x.act({ type: "report.ask", id: "t1", question: "Blue or red?" }, x.cap("t1"));
    await x.until(() => !x.card("t1").question, "an answer");
    await x.act({ type: "report.decided", id: "t1", choice: "The colour.", picked: "blue", why: "it is the brand's", undo: "change one line" }, x.cap("t1"));
    await x.report("t1");
    await x.until(() => x.card("t1").stage === "done", "t1 done");
    expect(x.s.starts).toEqual(["t1", "t2"]); // phase 2 waits for t2
    // t2 cannot go on without the operator: phase 2 is held, the next goal goes on
    await x.act({ type: "report.ask", id: "t2", question: "Delete the old table?", mustWait: true }, x.cap("t2"));
    await x.until(() => x.s.starts.includes("t4"), "the next goal");
    expect(x.card("t2")).toMatchObject({ column: "waiting", parked: { reason: "Delete the old table?" } });
    expect(x.run()?.active).toBe("g2");
    await x.up("t4", false); await x.act({ type: "report.finished", id: "t4", note: "looked into it" }, x.cap("t4"));
    await x.until(() => !!x.run()?.endedAt, "the end of the run");
    expect(x.card("t4").stage).toBe("done"); expect(x.s.starts).not.toContain("t3"); expect(x.s.awake).toBe(false);
    expect(readFileSync(join(x.dir, "p/../shipped"), "utf-8").trim()).toBe("t1");

    const text = readFileSync(x.run()!.report!, "utf-8");
    expect(text.match(/^#{2,3} .*$/gm)).toEqual(["## Goal: Goal 1 [g1]", "### Done", "### Decided for you", "### Waiting for you", "### Not started, or still at work", "### Not checked", "### Goal check", "## Goal: Goal 2 [g2]", "### Done", "### Not checked", "### Goal check"]);
    expect(text).toContain('- t1 "Card 1". Done did: Ship');
    expect(text).toContain('- t1 "Card 1": its plan was accepted: this way (/plan.md)');
    expect(text).toContain('- t1 "Card 1": The colour. Picked: blue. Why: it is the brand\'s. To undo: change one line.');
    expect(text).toMatch(/- t2 "Card 2": Delete the old table\? Answer in/);
    expect(text).toContain('- t3 "Card 3": in the backlog, phase 2');
    expect(text).toContain('- t1 "Card 1": no live check: a test');
    expect(text).toContain('- t4 "Card 4": work without code');
    expect(text.match(/The goal is not marked reached: that is yours to say\./g)).toHaveLength(2);
    expect(x.s.operator.at(-1)).toMatch(/^Automatic mode, .*: 2 done, 2 decided for you, 1 waiting for you\.\n- t2 "Card 2": Delete the old table\?\nReport: /);

    // Never as the operator's word, neither in the history nor to a session.
    const own = x.events().filter((e) => ["plan.accepted", "question.answered", "task.done", "workflow.started"].includes(e.kind) && e.task);
    expect(own.length).toBeGreaterThan(4);
    for (const e of own.filter((e) => e.kind !== "workflow.started" || e.text.startsWith("Marked done"))) expect(e.by).toEqual({ role: "daemon", via: "automatic" });
    expect(x.s.sent.join("\n")).not.toMatch(/The operator (accepted|answered|marked)/);
    expect(x.s.sent.some((m) => m.startsWith("t1: Automatic mode accepted the plan. Start building. The operator is away"))).toBe(true);
    expect(x.s.operator.join("\n")).not.toMatch(/has a plan ready|can start/);
  });

  it("says in the report which step failed, how often the work went back and which cards a session filed", async () => {
    const x = setup();
    x.yaml("base: develop\npre-done:\n  - name: Review\n    run: test -f ../ok || { touch ../ok; echo found a leak; exit 1; }\n    review: true\n");
    await x.goals("t1"); await x.on(); await x.up("t1");
    await x.act({ type: "task.create", title: "A later fix", ticket: null }, x.cap("t1"));
    await x.act({ type: "task.create", title: "My own idea" });
    await x.report("t1");
    await x.until(() => !!x.card("t1").fixing, "the send back");
    await x.report("t1");
    await x.until(() => !!x.run()?.endedAt, "the end of the run");

    const text = readFileSync(x.run()!.report!, "utf-8");
    expect(text).toMatch(/### Failed and sent back\n\n- t1 "Card 1": sent back 1 time\n  - Before review: Review failed: .*found a leak/);
    expect(text).toContain('### Cards the sessions filed\n\n- t2 "A later fix": filed by t1');
    expect(text).not.toContain("My own idea");
  });

  it("does on Manual and on Patrol exactly nothing of it", async () => {
    for (const mode of [undefined, "patrol"]) {
      const x = setup();
      await x.goals("t1 > t2"); if (mode) await x.act({ type: "mode.set", mode });
      await x.tick(); await x.tick();
      expect(x.s.starts).toEqual([]);
      await x.act({ type: "task.start", id: "t1" }); await x.up("t1");
      await x.act({ type: "report.plan-ready", id: "t1", note: "this way" }, x.cap("t1"));
      await x.tick(60_000); await x.tick();
      expect(x.card("t1").waiting?.kind).toBe("plan");
      await x.act({ type: "task.accept-plan", id: "t1" });
      await x.report("t1"); await x.until(() => x.card("t1").waiting?.kind === "finished", "the review");
      await x.tick(); await x.tick();
      expect(x.card("t1").stage).toBe("progress");
      expect(x.s.operator.some((t) => t.includes("phase 2 can start"))).toBe(true);
      expect(x.run()).toBeUndefined(); expect(x.s.awake).toBe(false);
      expect(existsSync(join(x.dir, "docs/alpha/runs"))).toBe(false);
    }
  });

  it("goes on with the same run after the daemon came back, and starts and reports nothing twice", async () => {
    const x = setup();
    await x.goals("t1"); await x.on(); await x.up("t1");
    const { startedAt } = x.run()!;
    x.w.planner.stop(); x.w.planner = x.make(); x.w.planner.boot();
    await x.tick(); await x.tick();
    expect(x.run()).toMatchObject({ startedAt, active: "g1" }); expect(x.s.starts).toEqual(["t1"]);
    await x.report("t1"); await x.until(() => !!x.run()?.endedAt);
    x.w.planner = x.make(); x.w.planner.boot(); await x.tick(); await x.tick();
    expect(x.s.operator.filter((t) => t.startsWith("Automatic mode, "))).toHaveLength(1);
    expect(x.events().filter((e) => e.kind === "run.started")).toHaveLength(1);
  });

  it("ends when the mode is turned down: nothing new is decided, a Done that runs is finished, the session is told once", async () => {
    const x = setup();
    x.yaml(YAML.replace("echo", "sleep 0.3; echo"));
    await x.goals("t1 t2 > t3"); await x.on(); await x.up("t1"); await x.up("t2");
    await x.report("t1"); await x.until(() => x.card("t1").column === "done", "Done to run");
    await x.act({ type: "report.plan-ready", id: "t2", note: "this" }, x.cap("t2"));
    await x.act({ type: "mode.set", mode: "manual" });
    await x.until(() => x.card("t1").stage === "done", "the Done that ran"); await x.tick();
    expect(x.card("t2").waiting?.kind).toBe("plan");
    expect(x.run()?.endedAt).toBeGreaterThan(0);
    expect(x.s.sent.filter((m) => m.includes("The operator decides again: ask as usual."))).toHaveLength(1);
    await x.on(); await x.until(() => x.card("t2").stage === "progress", "decided again");
    expect(x.run()?.endedAt).toBeUndefined();
    expect(x.events().filter((e) => e.kind === "run.started")).toHaveLength(2);
  });
});

describe("holding back", () => {
  it("starts no more sessions than the cap, counts them over everything at work, and never holds the operator's own start", async () => {
    const x = setup({ sessions: 2 });
    await x.goals("t1 t2 t3 t4"); await x.on(); await x.tick(); await x.tick();
    expect(x.s.starts).toEqual(["t1", "t2"]);
    await x.act({ type: "task.start", id: "t4" });
    expect(x.s.starts).toEqual(["t1", "t2", "t4"]);
    await x.up("t1"); await x.report("t1"); await x.until(() => x.card("t1").stage === "done"); await x.tick();
    expect(x.s.starts).toHaveLength(3); // t2 and t4 are at work
    await x.up("t2"); await x.act({ type: "report.ask", id: "t2", question: "May I?", mustWait: true }, x.cap("t2"));
    await x.until(() => x.s.starts.includes("t3"), "the place of the parked card");
  });
  it("a crew that is long in one command counts as at work", async () => {
    const x = setup({ sessions: 1 });
    await x.goals("t1 t2"); await x.on(); await x.until(() => x.s.starts.includes("t1"));
    x.w.planner.holder("alpha", "t1", { role: "crew", name: "t1", crewTaskId: "c1", agent: "claude" });
    x.s.crews.c1 = crewRecord("c1", "stalled"); x.s.activity["crew:c1"] = "busy"; x.w.planner.prompted("alpha", { crewTaskId: "c1", text: "📨 brief" });
    await x.tick(); await x.tick();
    expect(x.card("t1").light).toBe("stalled"); expect(x.s.starts).toEqual(["t1"]);
  });
  it("work that was reported finished before there was a review gets it before it is done", async () => {
    const x = setup();
    x.yaml("base: develop\npre-done:\n  - name: Push\n    run: \"true\"\ndone:\n  - name: Ship\n    run: echo $SQUADRANT_TASK >> ../shipped\n");
    await x.goals("t1"); await x.act({ type: "task.start", id: "t1" }); await x.up("t1"); await x.report("t1");
    await x.until(() => x.card("t1").waiting?.kind === "finished", "the steps without a review");
    x.yaml(YAML.replace("run: \"true\"", "run: \"echo $SQUADRANT_TASK >> ../reviewed\"")); await x.on();
    await x.until(() => x.card("t1").stage === "done", "done");
    expect(readFileSync(join(x.dir, "reviewed"), "utf-8").trim()).toBe("t1"); expect(readFileSync(join(x.dir, "shipped"), "utf-8").trim()).toBe("t1");
  });
  it("a refusal of the door parks the card with the reason, once", async () => {
    const x = setup();
    await x.goals("t1"); await x.on(); await x.up("t1"); await x.report("t1");
    await x.until(() => x.card("t1").finishing === undefined && !!x.card("t1").finished);
    // The review step was taken out of the file meanwhile.
    const y = setup(); await y.goals("t1"); await y.on(); await y.up("t1");
    y.yaml(YAML.replace(/pre-done:[^]*?done:/, "done:").replace("base: develop\n", "base: develop\n"));
    await y.report("t1"); await y.until(() => !!y.card("t1").parked, "the parking"); await y.tick(); await y.tick();
    expect(y.card("t1").parked?.reason).toBe("automatic mode could not mark it done: the done.yaml of alpha has no review step any more");
    expect(y.events().filter((e) => e.kind === "task.parked")).toHaveLength(1);
  });
  it("two sessions that fail on the model API within ten minutes stop new starts for half an hour", async () => {
    const x = setup({ sessions: 2 });
    await x.goals("t1 t2 t3"); await x.on(); await x.up("t1"); await x.up("t2");
    const fail = (id: string, e = "rate_limit") => x.w.planner.turnFailed(taskPaneKey("alpha", id), e);
    fail("t1"); fail("t1"); expect(x.run()?.pausedUntil).toBeUndefined();
    fail("t2", "invalid_request"); expect(x.run()?.pausedUntil).toBeUndefined();
    fail("t2"); fail("t1"); fail("t2");
    expect(x.run()).toMatchObject({ pausedUntil: x.s.now + 30 * 60_000, pausedWhy: expect.stringContaining("rate_limit") });
    expect(x.s.operator.filter((t) => t.includes("starts nothing new for 30 minutes"))).toHaveLength(1);
    x.s.activity[taskPaneKey("alpha", "t1")] = "idle";
    await x.tick(); await x.tick(); expect(x.s.starts).toEqual(["t1", "t2"]);
    // also after the daemon came back
    x.w.planner = x.make(); x.w.planner.boot(); await x.tick(); await x.tick(); expect(x.s.starts).toEqual(["t1", "t2"]);
    await x.tick(30 * 60_000); await x.tick();
    expect(x.s.starts).toEqual(["t1", "t2", "t3"]); expect(x.run()?.pausedUntil).toBeUndefined();
  });
  it("on battery it says so once, and under 20 % it starts nothing", async () => {
    const x = setup({ sessions: 1 });
    x.s.battery = { onBattery: true, percent: 50 };
    await x.goals("t1 > t2"); await x.on(); await x.up("t1"); await x.tick(61_000); await x.tick(61_000);
    expect(x.s.operator.filter((t) => t.includes("runs on battery (50 %)"))).toHaveLength(1);
    x.s.battery = { onBattery: true, percent: 12 }; await x.tick(61_000); await x.tick();
    await x.report("t1"); await x.until(() => x.card("t1").stage === "done"); await x.tick(); await x.tick();
    expect(x.s.starts).toEqual(["t1"]);
    x.s.battery = { onBattery: false, percent: 13 }; await x.tick(61_000); await x.tick(); await x.tick();
    expect(x.s.starts).toEqual(["t1", "t2"]);
  });
  it("lets the machine sleep when the setting says so", async () => {
    const x = setup({ keepAwake: false });
    await x.goals("t1"); await x.on(); await x.tick();
    expect(x.run()).toBeDefined(); expect(x.s.awake).toBe(false);
  });
});

describe("the morning", () => {
  it("has the short report of a run since the last one, and only then", async () => {
    const x = setup();
    const next = async (d: number) => { x.s.now = new Date(2026, 11, d, 9).getTime(); await x.tick(61_000); };
    await next(23); await x.goals("t1"); await x.on(); await x.up("t1");
    await next(24);
    expect(x.s.morning.at(-1)).toMatch(/Good morning\.\n\nAutomatic mode, 2026-12-23 09:0\d to now: 0 done/);
    expect(readFileSync(x.run()!.report!, "utf-8")).toContain("it goes on");
    await x.report("t1"); await x.until(() => !!x.run()?.endedAt);
    await next(25); expect(x.s.morning.at(-1)).toContain("1 done");
    await next(26); expect(x.s.morning.at(-1)).not.toContain("Automatic mode, ");
    expect(statusText(x.w.planner.board())).toContain("Mode: Automatic");
  });
});
